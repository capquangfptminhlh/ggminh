from pathlib import Path
p = Path(__file__).resolve().parent / 'licenses' / 'CAMOUFOX-MPL2-NOTICE.template.md'
s = p.read_text(encoding='utf-8')
assert s.count('camoufox-156.0.1-beta.36-prepared-source.tar.zst') == 2
assert 'camoufox-156.0.1-prepared-source.tar.zst' not in s
assert 'Before distribution, confirm recipient access' in s
assert 'and the CI build artifacts listed above at no charge' not in s
print('Source archive filename and distribution status: PASS')
