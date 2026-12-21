'use strict';

const {parentPort,workerData} = require('node:worker_threads');
const {runProbe} = require('./isolationProbe');
const controller = new AbortController();
parentPort.on('message', message => {
  if (message === 'cancel') controller.abort();
});

async function start() {
  const {packaged,executablePath,tempRoot} = workerData;
  const {firefox} = packaged ? require('../../vendor/playwright-core/index.js') : require('playwright-core');
  const result = await runProbe({
    firefox,executablePath,tempRoot,signal:controller.signal,
    onProgress:value => parentPort.postMessage({type:'progress',value})
  });
  parentPort.postMessage({type:'result',value:result});
}

start().catch(() => {
  parentPort.postMessage({type:'result',value:{status:'error'}});
}).finally(() => parentPort.close());
