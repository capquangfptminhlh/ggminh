'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {Worker} = require('node:worker_threads');

const categories = ['domCookie','httpCookie','localStorage','indexedDB'];
const empty = {completed:0,valuesChecked:0};
const invalid = 'Hãy kiểm tra lại gói Camoufox đã nhập rồi thử lại.';
const interrupted = 'Kiểm tra chưa hoàn tất. Hãy kiểm tra Camoufox và thử lại.';
const cleanupWarning = 'Chưa xác nhận được việc đóng hết các phiên thử. Hãy kiểm tra Camoufox trước khi chạy tiếp.';

function executeProbe({executablePath,tempRoot,packaged,signal,onProgress}) {
  return new Promise((resolve,reject) => {
    signal.throwIfAborted();
    // Do not inherit remote Playwright endpoints, debug settings or credentials.
    const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|COMSPEC|PROCESSOR_ARCHITECTURE|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|COMMONPROGRAMFILES(?:\(X86\))?|NUMBER_OF_PROCESSORS|OS|HOME|USERPROFILE|LOCALAPPDATA|APPDATA)$/i;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.test(key)));
    Object.assign(env,{TEMP:tempRoot,TMP:tempRoot,TMPDIR:tempRoot});
    const worker = new Worker(path.join(__dirname,'isolationWorker.js'),{
      workerData:{executablePath,tempRoot,packaged},env,execArgv:[]
    });
    let report,failed = false;
    const cancel = () => worker.postMessage('cancel');
    signal.addEventListener('abort',cancel,{once:true});
    // The probe has its own 150s deadline. Allow extra time for browser shutdown.
    const timer = setTimeout(() => { failed = true; void worker.terminate(); },260000);
    worker.on('message', ({type,value}) => {
      if (type === 'progress') onProgress(value);
      if (type === 'result') report = value;
    });
    worker.once('error',() => { failed = true; });
    worker.once('exit',code => {
      clearTimeout(timer);
      signal.removeEventListener('abort',cancel);
      if (failed || code !== 0 || !report) reject(Error('Probe stopped'));
      else resolve(report);
    });
  });
}

function counts(value) {
  const {completed,valuesChecked} = value || {};
  if (Number.isInteger(completed) && completed >= 0 && completed <= 7 && valuesChecked === 8*completed)
    return {completed,valuesChecked};
  return {...empty};
}

function summarize(report) {
  const progress = counts(report);
  if (report?.cleanupFailed)
    return {status:'error',reason:cleanupWarning,cleanupFailed:true,...progress};
  if (report?.status === 'passed' && progress.completed === 7 && !report.failedCheck)
    return {status:'passed',...progress};
  if (report?.status === 'failed' && categories.includes(report.failedCheck))
    return {status:'failed',failedCheck:report.failedCheck,...progress};
  return {status:'error',reason:interrupted,...progress};
}

async function removeOwnedDirectory(root,parent,identity) {
  const current = await fs.lstat(root,{bigint:true});
  if (!identity || !current.isDirectory() || current.isSymbolicLink() ||
      current.dev !== identity.dev || current.ino !== identity.ino ||
      path.dirname(root) !== parent || path.relative(root,await fs.realpath(root)))
    throw Error('Temporary directory changed');
  await fs.rm(root,{recursive:true,force:false,maxRetries:5,retryDelay:200});
}

function createSessionIsolation({manager,packaged=false,importing=()=>false,
                                 execute=executeProbe,tempParent=os.tmpdir()}) {
  let state = {status:'idle',...empty};
  let controller, pending;
  const status = () => ({...state});
  const busy = () => !!controller;
  const finished = () => pending || Promise.resolve(status());
  function onProgress(update) {
    if (busy() && ['start','check','restart','cleanup'].includes(update?.stage))
      state = {...state,stage:update.stage,...counts(update)};
  }
  async function perform(signal) {
    let root,parent,identity;
    let result = {status:'error',reason:invalid,...empty};
    try {
      if (manager && !manager.running && !importing()) {
        const verified = await manager.refreshAsync();
        if (verified?.valid && verified.available && !manager.running && !importing() && !signal.aborted) {
          const executablePath = manager.resolve('camoufox');
          if (!path.isAbsolute(executablePath)) throw Error('Invalid engine path');
          result.reason = interrupted;
          parent = await fs.realpath(tempParent);
          root = await fs.mkdtemp(path.join(parent,'lhm-check-'));
          identity = await fs.lstat(root,{bigint:true});
          signal.throwIfAborted();
          try {
            result = summarize(await execute({executablePath,tempRoot:root,packaged,signal,onProgress}));
          } catch {
            result = {status:'error',reason:cleanupWarning,cleanupFailed:true,...counts(state)};
          }
        }
      } else if (manager) result.reason = 'Hãy chờ nhập Camoufox xong rồi thử lại.';
    } catch {
      result = {status:'error',reason:result.reason,...counts(state)};
    }
    state = {...state,stage:'cleanup'};
    if (root) {
      try { await removeOwnedDirectory(root,parent,identity); }
      catch {
        return {status:'error',cleanupFailed:true,reason:'Không dọn được thư mục thử. Hãy kiểm tra thư mục tạm của Windows.',...counts(result)};
      }
    }
    if (signal.aborted && !result.cleanupFailed) return {status:'cancelled',...counts(result)};
    return result;
  }
  function run() {
    if (busy()) return status();
    state = {status:'running',stage:'verify',...empty};
    controller = new AbortController();
    pending = perform(controller.signal).then(result => {
      controller = null;
      state = {...result,stage:'done',finishedAt:new Date().toISOString()};
      return status();
    });
    return status();
  }
  function cancel() {
    if (busy()) {
      state = {...state,cancelling:true};
      controller.abort();
    }
    return status();
  }
  return {run,cancel,status,busy,finished};
}

module.exports = {createSessionIsolation};
