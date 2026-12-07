import hashlib
import json
import os
from pathlib import Path

p = Path(__file__).resolve().parent / 'licenses' / 'CAMOUFOX-MPL2-NOTICE.template.md'
s = p.read_text(encoding='utf-8')
assert s.count('camoufox-156.0.1-beta.36-prepared-source.tar.zst') == 2
assert 'camoufox-156.0.1-prepared-source.tar.zst' not in s
assert 'Before distribution, confirm recipient access' in s
assert 'and the CI build artifacts listed above at no charge' not in s
license_dir = p.parent
index = json.loads((license_dir / 'font-source-and-license-index.json').read_text(encoding='utf-8'))
assert len(index['fonts']) == index['font_count'] == 508
noto_rows = [row for row in index['fonts'] if row['source_repo'] == 'notofonts/noto-fonts']
assert len(noto_rows) == 87
for row in noto_rows:
    assert len(row['licenses']) == 1, row['candidate_path']
    license_entry = row['licenses'][0]
    assert license_entry['source_path'] == 'LICENSE', row['candidate_path']
    assert license_entry['git_blob_sha1'] == 'c82d72e422e2d08c5ab439b6bac7c2177ea0c565'
for license_entry in {entry['local_path']: entry for row in index['fonts'] for entry in row['licenses']}.values():
    data = (license_dir / license_entry['local_path']).read_bytes()
    candidates = (data, data.replace(b'\r\n', b'\n')) if os.name == 'nt' else (data,)
    blob_ids = {hashlib.sha1(f'blob {len(content)}\0'.encode('ascii') + content).hexdigest() for content in candidates}
    assert license_entry['git_blob_sha1'] in blob_ids, license_entry['local_path']
    assert not data.startswith((b'../', b'./')), license_entry['local_path']
runtime_notices = {
    'dxc-LICENSE.TXT': '27a49e35d1da96eba18fba54bc882667ff0ff8c0254f16f2b6e165d605ba7df8',
    'dxc-ThirdPartyNotices.txt': '19512a5d0a015ef16d167272c164da49a604614a786206212a80ad486ed0be6d',
    'onnxruntime-LICENSE.txt': '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c',
    'onnxruntime-ThirdPartyNotices.txt': 'e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc',
    'winappsdk-2.2.0-license.txt': '5b11e6347756e40fe0274bc08c97f89201b94f0d50181a09a00f1f4740840501',
    'winappsdk-2.2.0-NOTICE.txt': '572b43d41dea717dae7dc5de69acb20a74df025e8f5a3c0aa6f7bca02615e23c',
}
for name, expected in runtime_notices.items():
    data = (license_dir / 'verified-source-documents' / name).read_bytes()
    assert hashlib.sha256(data).hexdigest() == expected, name
print('Source notice, font licenses and runtime notices: PASS')
