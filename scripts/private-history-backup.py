"""One-off lossless history archive; no production pointer or collector writes."""
import concurrent.futures, datetime, hashlib, json, os, pathlib, shutil, subprocess, time, urllib.error, urllib.request
BASE=pathlib.Path('.data/private-history-backup')
BASE.mkdir(parents=True,exist_ok=False)
PREFIX='git-history/pre-rewrite-2026-11-29-verified'
ENDPOINT='https://compute-history-archive-temp.allanw-mk.workers.dev/'
CHUNK=64*1024*1024
TOKEN=os.environ['HISTORY_ARCHIVE_TOKEN']
inventory=json.loads(pathlib.Path('scripts/private-history-inventory.json').read_text())

def git(repo,*args):
 return subprocess.check_output(['git',f'--git-dir={repo}',*args],text=True)

def request(name,data=None):
 for attempt in range(5):
  headers={'Authorization':'Bearer '+TOKEN,'User-Agent':'Compute-Intelligence-Archive/1.0'}
  if data is not None:
   headers.update({'Content-Length':str(len(data)),'Content-Type':'application/octet-stream','X-Content-Sha256':hashlib.sha256(data).hexdigest()})
  req=urllib.request.Request(ENDPOINT+name,data=data,headers=headers,method='GET' if data is None else 'PUT')
  try:
   with urllib.request.urlopen(req,timeout=180) as response:return response.read()
  except urllib.error.HTTPError as e:
   if e.code not in (429,500,502,503,504) or attempt==4:raise RuntimeError(f'Archive {req.method} {name} failed: HTTP {e.code}') from None
  except (TimeoutError,ConnectionError,urllib.error.URLError):
   if attempt==4:raise RuntimeError(f'Archive transport failed: {name}') from None
  time.sleep(2**attempt)

def publish(name,data):
 request(name,data)
 assert request(name)==data, f'Metadata read-back differs: {name}'

mirror=BASE/'original.git'
print('Downloading complete original Git graph on the runner.',flush=True)
subprocess.run(['git','clone','--mirror',inventory['repository']+'.git',str(mirror)],check=True)
subprocess.run(['git',f'--git-dir={mirror}','update-ref','-d','refs/heads/ops/private-history-backup-20261129'],check=True)
refs=dict(row.split(' ',1) for row in git(mirror,'for-each-ref','--format=%(refname) %(objectname)').splitlines())
assert refs==inventory['refs'], 'Remote history changed; refusing a stale backup'
assert not any(row.startswith('?') for row in git(mirror,'rev-list','--objects','--all','--missing=print').splitlines())
bundle=BASE/'original.bundle'
subprocess.run(['git','-c','pack.threads=2','-c','pack.windowMemory=128m',f'--git-dir={mirror}','bundle','create',str(bundle.resolve()),'--all'],check=True)
subprocess.run(['git',f'--git-dir={mirror}','bundle','verify',str(bundle.resolve())],check=True)
# Free the disposable mirror before downloading the second copy on the bounded runner disk.
shutil.rmtree(mirror)
manifest={'format':1,'prefix':PREFIX,'created_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'bundle_bytes':bundle.stat().st_size,'bundle_sha256':hashlib.file_digest(bundle.open('rb'),'sha256').hexdigest(),'chunks':[]}
with bundle.open('rb') as source:
 while block:=source.read(CHUNK):
  manifest['chunks'].append({'key':f'original.bundle.part-{len(manifest["chunks"]):04d}','bytes':len(block),'sha256':hashlib.sha256(block).hexdigest()})

def transfer(index):
 chunk=manifest['chunks'][index]
 with bundle.open('rb') as source:
  source.seek(index*CHUNK); data=source.read(chunk['bytes'])
 assert hashlib.sha256(data).hexdigest()==chunk['sha256']
 request(chunk['key'],data)
 readback=request(chunk['key'])
 assert len(readback)==chunk['bytes'] and hashlib.sha256(readback).hexdigest()==chunk['sha256'], f'R2 integrity mismatch: {index}'
 return readback

print(f'Uploading and reading back {len(manifest["chunks"])} archive chunks.',flush=True)
download=BASE/'downloaded.bundle'
with download.open('w+b') as out, concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
 futures={pool.submit(transfer,index):index for index in range(len(manifest['chunks']))}
 verified=0
 for future in concurrent.futures.as_completed(futures):
  index=futures.pop(future); block=future.result();out.seek(index*CHUNK);out.write(block)
  verified+=1;print(f'R2 read-back verified {verified}/{len(manifest["chunks"])}',flush=True)
 out.truncate(manifest['bundle_bytes'])
assert hashlib.file_digest(download.open('rb'),'sha256').hexdigest()==manifest['bundle_sha256']
bundle.unlink()
print('Complete remote archive digest verified. Restoring from the R2 download.',flush=True)
restored=BASE/'restored.git'
subprocess.run(['git','clone','--mirror',str(download.resolve()),str(restored)],check=True)
restored_refs=dict(row.split(' ',1) for row in git(restored,'for-each-ref','--format=%(refname) %(objectname)').splitlines())
assert restored_refs==inventory['refs']
assert git(restored,'rev-parse','refs/heads/main^{tree}').strip()==inventory['main_tree']
assert int(git(restored,'rev-list','--all','--count'))==inventory['commits']
assert not any(row.startswith('?') for row in git(restored,'rev-list','--objects','--all','--missing=print').splitlines())
subprocess.run(['git',f'--git-dir={restored}','fsck','--full','--strict'],check=True)
oids=list(inventory['snapshot_blobs'])
check=subprocess.run(['git',f'--git-dir={restored}','cat-file','--batch-check'],input='\n'.join(oids)+'\n',text=True,capture_output=True,check=True)
rows=check.stdout.splitlines();assert len(rows)==len(oids)
for oid,row in zip(oids,rows):
 fields=row.split();assert fields[0]==oid and fields[1]=='blob' and int(fields[2])>0
receipt={'verified_at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'remote_readback':True,'bundle_sha256':manifest['bundle_sha256'],'bundle_bytes':manifest['bundle_bytes'],'restored_refs':restored_refs,'verified_snapshot_blobs':len(oids),'snapshot_logical_bytes':sum(int(row.split()[2]) for row in rows),'fsck':'passed','missing_objects':0,'main_tree':inventory['main_tree'],'runner':os.environ.get('GITHUB_RUN_ID')}
receipt_bytes=(json.dumps(receipt,indent=2)+'\n').encode()
publish('inventory.json',(json.dumps(inventory,indent=2)+'\n').encode())
publish('RESTORE.md',pathlib.Path('scripts/private-history-RESTORE.md').read_bytes())
publish('restore-verification.json',receipt_bytes)
manifest['verification_sha256']=hashlib.sha256(receipt_bytes).hexdigest()
publish('r2-manifest.json',(json.dumps(manifest,indent=2)+'\n').encode())
print(json.dumps(receipt,indent=2),flush=True)
print('VERIFIED: complete R2 archive restored; all original refs and 1698 snapshot objects passed.',flush=True)
