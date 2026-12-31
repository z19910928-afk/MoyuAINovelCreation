import ctypes,hashlib,os,re,shutil,subprocess,sys,tempfile,time
from ctypes import wintypes
from pathlib import Path
import psutil,pywintypes,win32api,win32con,win32event,win32file,win32job,win32process
RT=Path(__file__).resolve().parents[2];CT=170.;GN=1490.;EG=5.;KG=3.;SL=.05;CNW=0x08000000;SUSP=4
C={'old':'b18d581d80e116a6a54b52f8e88f299aea3f2749','fixed':'807cb168f1e5b221564ac34907e2345dd6137879'}
H={'old':'820de1ee2942accdeeb788d1da4728a738d8c5126652a7455b7a5cb0bafc648c','fixed':'03460398ed91f527102e2fbe101c2829b4daa4d1b68e71c8605523dc5e447eab'}
R=[('fixed','raw','native'),('old','raw','native'),('fixed','raw','auto'),('old','raw','auto'),('fixed','known','native'),('old','known','native'),('fixed','known','auto'),('old','known','auto'),('old','raw','auto'),('fixed','raw','auto'),('old','folder','native'),('fixed','desk','native'),('fixed','docs','native'),('fixed','normal','native'),('fixed','paired','native'),('old','raw','auto'),('fixed','bare','native'),('old','bare','auto')]
K=r'[a-z][a-z0-9_-]{0,39}';V=r'(?:-?\d{1,16}(?:\.\d{1,8})?|[A-Za-z0-9][A-Za-z0-9_.-]{0,63})';P=K+'='+V;Q=P+r'(?: '+P+r'){0,23}'
HT=r'(?:FILE|ACTION|CLICK_FAIL|BASELINE|STOP|STATE|EVIDENCE|FAIL|CTRL_COUNTS)'
L=r'[A-Z][A-Z0-9_]{0,39}'
RX=re.compile(r'^(?:G '+Q+r'|H (?:DLG(?: (?:(?:STAGE_START|EXIT|CTRL_COUNTS)(?: '+Q+r')?|'+L+' '+Q+r'))?|VERIFY(?: final(?: '+Q+r')?| '+Q+r'| '+V+r')?|STOP_FAIL='+V+r'|'+HT+r'(?: '+Q+r'| '+V+r')?))$')
try:
 _IP=ctypes.WinDLL('kernel32',use_last_error=True).IsProcessInJob
 _IP.argtypes=[wintypes.HANDLE,wintypes.HANDLE,ctypes.POINTER(wintypes.BOOL)];_IP.restype=wintypes.BOOL
except Exception:_IP=None
def emit(s):sys.stdout.write(s+'\n');sys.stdout.flush()
def exn(e):
 for k in ('winerror','errno'):
  v=getattr(e,k,None)
  if isinstance(v,int):return v
 try:
  if e.args and isinstance(e.args[0],int):return e.args[0]
 except Exception:pass
 return 0
def inj(h,j):
 try:
  if hasattr(win32job,'IsProcessInJob'):
   try:return bool(win32job.IsProcessInJob(h,j))
   except TypeError:pass
  if _IP is None:return None
  r=wintypes.BOOL()
  if not _IP(wintypes.HANDLE(int(h)),wintypes.HANDLE(int(j)),ctypes.byref(r)):return None
  return bool(r.value)
 except Exception:return None
def rq(a,c=RT,t=30):
 e=os.environ.copy();e['GIT_TERMINAL_PROMPT']='0';e['GCM_INTERACTIVE']='never'
 try:return subprocess.run([str(x) for x in a],cwd=str(c) if c else None,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,shell=False,timeout=t,creationflags=CNW,env=e)
 except Exception:return None
def st(d,g):
 a=rq([g,'rev-parse','HEAD'],d,20);b=rq([g,'status','--porcelain'],d,60)
 return None if not a or not b or a.returncode or b.returncode else (a.stdout.strip(),b.stdout)
def sha(p):
 h=hashlib.sha256()
 try:
  with open(p,'rb') as f:
   for b in iter(lambda:f.read(1<<20),b''):h.update(b)
  return h.hexdigest()
 except Exception:return None
def vf(d,m,g):
 s=st(d,g);return bool(s and s[0].lower()==C[m].encode() and not s[1].strip() and sha(d/'desktop'/'main.cjs')==H[m])
def mk(dst,m,g):
 r=rq([g,'-c','core.autocrlf=false','clone','--no-local','--no-hardlinks','--no-checkout',RT,dst],dst.parent,180)
 if not r or r.returncode:return False
 r=rq([g,'config','core.autocrlf','false'],dst)
 if not r or r.returncode:return False
 r=rq([g,'checkout','--detach',C[m]],dst,120)
 return bool(r and not r.returncode and vf(dst,m,g))
def jobn(j):
 try:return int(win32job.QueryInformationJobObject(j,win32job.JobObjectBasicAccountingInformation)['ActiveProcesses'])
 except Exception:return None
def mkjob(name):
 j=win32job.CreateJobObject(None,name)
 try:
  q=win32job.QueryInformationJobObject(j,win32job.JobObjectExtendedLimitInformation)
  q['BasicLimitInformation']['LimitFlags']|=win32job.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
  win32job.SetInformationJobObject(j,win32job.JobObjectExtendedLimitInformation,q);return j
 except Exception:
  try:win32api.CloseHandle(j)
  except Exception:pass
  raise
def jzero(j,sec):
 e=time.monotonic()+sec
 while True:
  n=jobn(j)
  if n is None:return False
  if n==0:return True
  if time.monotonic()>=e:return False
  time.sleep(SL)
def jkill(j):
 try:win32job.TerminateJobObject(j,1)
 except Exception:pass
 return jzero(j,KG)
def killstart(hp,j):
 ec=0
 if j:
  try:win32job.TerminateJobObject(j,1)
  except Exception as e:ec=exn(e)
 if hp:
  try:
   if win32event.WaitForSingleObject(hp,0)!=win32event.WAIT_OBJECT_0:
    try:win32process.TerminateProcess(hp,1)
    except Exception as e:
     if not ec:ec=exn(e)
  except Exception as e:
   if not ec:ec=exn(e)
  try:
   if win32event.WaitForSingleObject(hp,int(KG*1000))!=win32event.WAIT_OBJECT_0:return ec or 258
  except Exception as e:return ec or exn(e)
 if j and not jzero(j,EG):return ec or 1
 return 0
def lip(x):return x in ('::1','::ffff:127.0.0.1') or x.startswith('127.')
def sample(pid,ports):
 try:
  r=psutil.Process(pid);ps=[r]+r.children(recursive=True);pids={p.pid for p in ps}
 except psutil.NoSuchProcess:return True
 except Exception:return False
 try:cs=psutil.net_connections(kind='tcp')
 except Exception:return False
 for c in cs:
  if c.pid in pids and c.status==psutil.CONN_LISTEN and c.laddr and lip(c.laddr.ip):ports.add(int(c.laddr.port))
 return True
def norelease(ports):
 if not ports:return True
 try:cs=psutil.net_connections(kind='tcp')
 except Exception:return False
 return not any(c.status==psutil.CONN_LISTEN and c.laddr and c.laddr.port in ports for c in cs)
def relay(p):
 ok=False
 try:
  with open(p,'rb') as f:
   for b in f:
    s=b.rstrip(b'\r\n')
    if s==b'CASE_OK':ok=True;emit('CASE_OK');continue
    try:t=s.decode('ascii')
    except Exception:continue
    if t and len(t)<=2000 and RX.fullmatch(t):emit(t)
 except Exception:pass
 return ok
def sp(cmd,log,cwd,jn):
 hi=ho=ht=hp=j=None;stage='HANDLES'
 try:
  sa=pywintypes.SECURITY_ATTRIBUTES();sa.bInheritHandle=1
  hi=win32file.CreateFile('NUL',win32con.GENERIC_READ,win32con.FILE_SHARE_READ|win32con.FILE_SHARE_WRITE,sa,win32con.OPEN_EXISTING,win32con.FILE_ATTRIBUTE_NORMAL,0)
  ho=win32file.CreateFile(str(log),win32con.GENERIC_WRITE,win32con.FILE_SHARE_READ|win32con.FILE_SHARE_WRITE,sa,win32con.CREATE_ALWAYS,win32con.FILE_ATTRIBUTE_NORMAL,0)
  si=win32process.STARTUPINFO();si.dwFlags|=0x100;si.hStdInput=hi;si.hStdOutput=ho;si.hStdError=ho
  stage='CREATE_JOB';j=mkjob(jn)
  old=os.environ.get('MOYU_WIN_JOB');os.environ['MOYU_WIN_JOB']=jn
  try:
   stage='CREATE_PROCESS'
   hp,ht,pid,_=win32process.CreateProcess(None,subprocess.list2cmdline([str(x) for x in cmd]),None,None,1,32|SUSP,None,str(cwd),si)
  finally:
   if old is None:os.environ.pop('MOYU_WIN_JOB',None)
   else:os.environ['MOYU_WIN_JOB']=old
  stage='ASSIGN_JOB';win32job.AssignProcessToJobObject(j,hp)
  stage='VERIFY_JOB'
  if inj(hp,j) is not True:raise OSError(win32api.GetLastError())
  stage='RESUME'
  if win32process.ResumeThread(ht)!=1:raise OSError(win32api.GetLastError())
  return (j,hp,pid),None,0,0
 except Exception as e:
  ec=exn(e);ce=killstart(hp,j)
  for h in (hp,j):
   if h:
    try:win32api.CloseHandle(h)
    except Exception as x:
     if not ce:ce=exn(x)
  return None,stage,ec,ce
 finally:
  for h in (hi,ho,ht):
   if h:
    try:win32api.CloseHandle(h)
    except Exception:pass
def cell(app,tmp,m,p,meth,node,case,dl):
 log=tmp/'node.log';ports=set();jn='moyu-win-'+os.urandom(16).hex()
 z,stage,ec,ce=sp([node,case,app,tmp,m,p,meth],log,RT,jn)
 if not z:
  emit('G fail-stage=%s error-name=%d cleanup-error=%d'%(stage,ec,ce))
  return False,'SPAWN_FAIL',False
 j,hp,pid=z;cd=time.monotonic()+CT;timed=moni=resid=portbad=False;rc=None;clear=True
 try:
  while True:
   if not sample(pid,ports) or jobn(j) is None:moni=True;break
   if win32event.WaitForSingleObject(hp,50)==win32event.WAIT_OBJECT_0:break
   if time.monotonic()>=min(cd,dl):timed=True;break
  if timed or moni:clear=jkill(j)
  else:
   rc=win32process.GetExitCodeProcess(hp)
   if jzero(j,EG):clear=True
   else:resid=True;clear=jkill(j)
  if clear:clear=(jobn(j)==0)
  if not clear:emit('G fail-stage=CLEANUP cleanup-error=1');return False,'CLEANUP_FAIL',False
  oklog=relay(log);portbad=not norelease(ports)
  if portbad:return False,'PORT_RESIDUE',False
  if moni:return False,'MONITOR_FAIL',False
  if timed:return False,'TIMEOUT',True
  if resid:return False,'RESIDUE',True
  if rc!=0:return False,'NONZERO',True
  if not oklog:return False,'NO_CASE_OK',True
  return True,'PASS',True
 except BaseException:
  jkill(j);raise
 finally:
  for h in (hp,j):
   try:win32api.CloseHandle(h)
   except Exception:pass
def stop(a):
 hj=he=hb=None
 try:
  if len(a)!=5:return False,'ARG'
  jn=os.environ.get('MOYU_WIN_JOB','')
  if not re.fullmatch(r'moyu-win-[0-9a-f]{32}',jn):return False,'JOB'
  try:
   mp=int(a[0]);bp_id=int(a[1]);port=int(a[2]);exe=a[3];hs=a[4]
  except Exception:return False,'ARG'
  if mp<=0 or bp_id<=0 or mp==bp_id or not 1<=port<=65535 or not exe:return False,'ARG'
  try:hw=int(hs,0)
  except Exception:
   try:hw=int(hs)
   except Exception:return False,'ARG'
  if hw<=0:return False,'ARG'
  try:ep=psutil.Process(mp);bp=psutil.Process(bp_id)
  except Exception:return False,'PROC'
  try:bt=bp.create_time();et=ep.create_time()
  except Exception:return False,'PROC'
  try:
   if not os.path.isabs(exe) or not os.path.samefile(ep.exe(),exe):return False,'EXE'
  except Exception:return False,'EXE'
  try:
   tw,wp=win32process.GetWindowThreadProcessId(hw)
   if not tw or wp!=ep.pid:return False,'WINDOW'
  except Exception:return False,'WINDOW'
  if bp.name().lower()!='python.exe':return False,'CHILD'
  if bp.ppid()!=ep.pid or bt+0.002<et:return False,'OWNER'
  cl=bp.cmdline()
  if not any(str(x).replace('/','\\').lower().endswith('desktop\\service_entry.py') for x in cl):return False,'CMD'
  try:hj=win32job.OpenJobObject(0x0004,False,jn)
  except Exception:return False,'JOB'
  try:
   he=win32api.OpenProcess(0x1000,False,ep.pid)
   hb=win32api.OpenProcess(0x1000,False,bp.pid)
  except Exception:return False,'JOB_QUERY'
  qe=inj(he,hj);qb=inj(hb,hj)
  if qe is None or qb is None:return False,'JOB_QUERY'
  if not qe or not qb:return False,'JOB_OWNER'
  cs=psutil.net_connections(kind='tcp')
  if not any(c.pid==bp.pid and c.status==psutil.CONN_LISTEN and c.laddr and c.laddr.port==port and lip(c.laddr.ip) for c in cs):return False,'PORT'
  if not ep.is_running() or abs(ep.create_time()-et)>0.002 or abs(bp.create_time()-bt)>0.002:return False,'REUSE'
  bp.terminate();bp.wait(timeout=5);end=time.monotonic()+5
  while True:
   cs=psutil.net_connections(kind='tcp')
   if not any(c.status==psutil.CONN_LISTEN and c.laddr and c.laddr.port==port for c in cs):return True,'OK'
   if time.monotonic()>=end:return False,'PORT_WAIT'
   time.sleep(SL)
 except Exception:return False,'STOP'
 finally:
  for h in (he,hb,hj):
   if h:
    try:win32api.CloseHandle(h)
    except Exception:pass
def main():
 if len(sys.argv)>1 and sys.argv[1]=='--stop':
  if len(sys.argv)!=7:emit('STOP_FAIL_ARG');return 4
  ok,why=stop(sys.argv[2:]);emit('STOP_OK=1' if ok else 'STOP_FAIL_'+why);return 0 if ok else 4
 emit('MATRIX_BEGIN=1');dl=time.monotonic()+GN;rt=os.environ.get('RUNNER_TEMP')
 if not rt or not Path(rt).is_dir():emit('MATRIX_SETUP_FAIL=TEMP');emit('MATRIX_RESULT=FAIL');return 1
 rt=Path(rt).resolve();git=shutil.which('git');node=shutil.which('node');case=RT/'diagnostics'/'moyu-win'/'case.cjs'
 if not git or not node or not case.is_file():emit('MATRIX_SETUP_FAIL=TOOLS');emit('MATRIX_RESULT=FAIL');return 1
 orig=st(RT,git)
 if orig is None:emit('MATRIX_SETUP_FAIL=REPO');emit('MATRIX_RESULT=FAIL');return 1
 try:cp=Path(tempfile.mkdtemp(prefix='moyu-win-clones-',dir=str(rt)))
 except Exception:emit('MATRIX_SETUP_FAIL=TMPROOT');emit('MATRIX_RESULT=FAIL');return 1
 clones={}
 for m in ('old','fixed'):
  if not mk(cp/m,m,git):emit('MATRIX_SETUP_FAIL=CLONE');emit('MATRIX_RESULT=FAIL');return 1
  clones[m]=cp/m
 emit('MATRIX_CLONES_READY=2');emit('MATRIX_HASH_CHECK=1');emit('MATRIX_CELLS_TOTAL='+str(len(R)))
 res=[];abort=False;integ=True;proc=True
 for i,(m,p,meth) in enumerate(R,1):
  if time.monotonic()>=dl:emit('MATRIX_TIMEOUT_GLOBAL=1');abort=True;break
  if not vf(clones[m],m,git) or st(RT,git)!=orig:emit('MATRIX_INTEGRITY_FAIL=1');integ=False;abort=True;break
  try:tmp=Path(tempfile.mkdtemp(prefix='moyu-cell-%02d-'%i,dir=str(rt)))
  except Exception:emit('MATRIX_SETUP_FAIL=CELLTMP');abort=True;break
  emit('MATRIX_CELL_START='+str(i));emit('MATRIX_CELL_SPEC=%d:%s:%s:%s'%(i,m,p,meth))
  ok,why,safe=cell(clones[m],tmp,m,p,meth,node,case,dl);res.append(ok)
  emit('MATRIX_CELL_OK='+('1' if ok else '0'))
  if not ok:emit('MATRIX_CELL_REASON='+why)
  if not safe:proc=False;emit('MATRIX_ABORT=CLEANUP');abort=True;break
  if not vf(clones[m],m,git) or st(RT,git)!=orig:emit('MATRIX_INTEGRITY_FAIL=1');integ=False;abort=True;break
 for m in ('old','fixed'):
  if not vf(clones[m],m,git):integ=False
 if st(RT,git)!=orig:integ=False
 passed=sum(1 for x in res if x);failed=len(R)-passed
 emit('MATRIX_PROC_OK='+('1' if proc else '0'));emit('MATRIX_INTEGRITY_OK='+('1' if integ else '0'))
 emit('MATRIX_CELLS_PASS='+str(passed));emit('MATRIX_CELLS_FAIL='+str(failed))
 if not abort and proc and integ and len(res)==len(R) and passed==len(R):emit('MATRIX_RESULT=PASS');return 0
 emit('MATRIX_RESULT=FAIL');return 1
if __name__=='__main__':
 try:rc=main()
 except BaseException:emit('MATRIX_FATAL=1');rc=1
 raise SystemExit(rc)
