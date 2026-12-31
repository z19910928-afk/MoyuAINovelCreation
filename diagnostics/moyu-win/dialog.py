import os,sys,time,re,stat,ctypes,win32gui,win32con,win32process
from ctypes import wintypes
START=time.monotonic(); MAIN=0; BROWSER=0; SHELL_USED=0
U=ctypes.WinDLL("user32",use_last_error=True)
U.SendMessageTimeoutW.argtypes=[wintypes.HWND,wintypes.UINT,wintypes.WPARAM,ctypes.c_void_p,wintypes.UINT,wintypes.UINT,ctypes.POINTER(ctypes.c_size_t)]
U.SendMessageTimeoutW.restype=ctypes.c_size_t
def now_ms(): return int((time.monotonic()-START)*1000)
def log(tag,**kv): print(f"{tag} ms={now_ms()}"+("" if not kv else " "+" ".join(f"{k}={int(v)}" for k,v in kv.items())),flush=True)
def fail(tag): print(f"{tag} ms={now_ms()}",flush=True); raise SystemExit(1)
def msg(h,m,w=0,l=0,ms=700): r=ctypes.c_size_t(); ok=U.SendMessageTimeoutW(h,m,w,l,3,ms,ctypes.byref(r)); return r.value if ok else None
def text(h,lim=4096):
 n=msg(h,0x000E); b=ctypes.create_unicode_buffer(max(2,min(n+1,lim))) if n is not None else None; g=msg(h,0x000D,len(b),ctypes.cast(b,ctypes.c_void_p).value) if b is not None else None; return b.value if g is not None else None
def settext(h,s): b=ctypes.create_unicode_buffer(s); r=msg(h,0x000C,0,ctypes.cast(b,ctypes.c_void_p).value,1200); return r is not None and r!=0
def cls(h): return win32gui.GetClassName(h) if win32gui.IsWindow(h) else ""
def pidof(h): return win32process.GetWindowThreadProcessId(h)[1] if h and win32gui.IsWindow(h) else 0
def cid(h): return win32gui.GetDlgCtrlID(h) if h and win32gui.IsWindow(h) else 0
def kids(h): a=[]; win32gui.EnumChildWindows(h,lambda c,p:(a.append(c),True)[1],None); return a
def norm(t): return re.sub(r"\s+"," ",(t or "").replace("&","")).strip().lower()
def btn(h,ids,lab): a=[c for c in kids(h) if win32gui.IsWindowVisible(c) and win32gui.IsWindowEnabled(c) and cls(c).lower()=="button" and cid(c) in ids and norm(text(c,128))==lab]; return a[0] if len(a)==1 else 0
def anc(c,n=6): p=win32gui.GetParent(c) if c and n>0 else 0; return False if not p else (True if cls(p).lower()=="comboboxex32" and cid(p)==1148 else anc(p,n-1))
def file_edit(h): a=[c for c in kids(h) if win32gui.IsWindowVisible(c) and win32gui.IsWindowEnabled(c) and cls(c).lower()=="edit" and not (win32gui.GetWindowLong(c,win32con.GWL_STYLE)&0x0800) and (cid(c) in (1152,1001) or anc(c))]; return a[0] if len(a)==1 else 0
def owners(h): return [] if not (o:=win32gui.GetWindow(h,win32con.GW_OWNER)) else [o]+owners(o)
def tops(): a=[]; win32gui.EnumWindows(lambda h,p:(a.append(h) if win32gui.IsWindowVisible(h) and cls(h)=="#32770" and pidof(h)==MAIN else None,True)[1],None); return a
def normtxt(t): return re.sub(r"\s+"," ",(t or "").replace("\u2019","'").replace("\u2018","'")).strip().lower()
def evof(t):
 t=normtxt(t); return (int("javascript error" in t),int("uncaught exception" in t),int(re.search(r"failed to get ['\"]?downloads['\"]? path",t) is not None))
def classic(h): return " ".join([text(h) or ""]+[t for c in kids(h) if (t:=text(c,4096))])
def shell_ev(h):
 if not (h and win32gui.IsWindow(h) and pidof(h)==MAIN and cls(h)=="#32770"): return (0,)*9
 t=normtxt(classic(h)+" "+" ".join(uia_texts(h))); desktop=int(re.search(r"\bdesktop\b",t) is not None); documents=int(re.search(r"\bdocuments?\b",t) is not None); downloads=int(re.search(r"\bdownloads?\b",t) is not None); offline=int(re.search(r"\boffline\b",t) is not None)
 pathmiss=int(re.search(r"\b(?:path|folder|directory|location|item)\b[^.]{0,120}\b(?:not found|cannot be found|could not be found|cannot find|could not find|does not exist|doesn't exist|not exist|invalid|not valid|not appear to be valid|unavailable|not available|not accessible|inaccessible|no longer located|missing)\b",t) is not None or re.search(r"\b(?:cannot find|could not find|couldn't find|can't find|invalid)\b[^.]{0,120}\b(?:path|folder|directory|location|item)\b",t) is not None or re.search(r"\b(?:directory|folder) name is invalid\b|\b(?:path|folder|directory)\s+(?:is|was)\s+invalid\b|\bthe system cannot find the path\b|\bcould not find this item\b|\bwindows cannot find\b|\bno longer located\b",t) is not None or re.search(r"(?:\bdesktop\b|\bdocuments?\b|\bdownloads?\b)[^.]{0,80}\b(?:not found|missing|unavailable|not available|not accessible|inaccessible|does not exist|doesn't exist|invalid|not valid)\b",t) is not None)
 location=int(re.search(r"\blocation\b[^.]{0,90}\b(?:not available|unavailable|not accessible|inaccessible|cannot be found|could not be found|not found)\b|\b(?:not available|unavailable|not accessible|inaccessible)\b[^.]{0,90}\blocation\b",t) is not None)
 permission=int(re.search(r"\b(?:access (?:is )?denied|permission denied|do not have (?:the )?(?:appropriate )?permissions?|don't have permission|not authorized|folder access denied|not accessible|inaccessible|unable to access|cannot access|can't access|could not access)\b",t) is not None)
 network=int(re.search(r"\bnetwork\b[^.]{0,80}\b(?:path|location|drive|connection|resource|name)\b[^.]{0,80}\b(?:not found|unavailable|not available|unreachable|disconnected|no longer available)\b|\bnetwork path (?:was )?not found\b|\bnetwork\b[^.]{0,40}\b(?:unavailable|not available|offline|not connected)\b|\b(?:disconnected|offline)\b[^.]{0,60}\b(?:network|folder|location|drive|file)\b",t) is not None)
 bad=int(re.search(r"\b(?:delete|overwrite|replace|format|erase)\b",t) is not None)
 strict=int(re.search(r"\blocation is not available\b|\bthe system cannot find the path specified\b|\b(?:path|folder|directory|desktop) (?:is |was )?(?:not found|missing|unavailable|not available|does not exist|doesn't exist|cannot be found|could not be found|invalid)\b|\b(?:cannot|could not) find (?:the )?(?:path|folder|directory)\b|\bwindows cannot find (?:the )?(?:path|folder|directory)\b",t) is not None)
 good=int(not bad and strict)
 return desktop,documents,downloads,pathmiss,location,permission,network,offline,good
def uia_parts(h):
 try:
  from pywinauto import Desktop
  w=Desktop(backend="uia").window(handle=h); ts=[w.window_text() or ""]; ok=[]
  for c in w.descendants():
   try:
    t=c.window_text() or ""
    if t:ts.append(t)
    if (getattr(c.element_info,"control_type","") or "").lower()=="button" and norm(t)=="ok":ok.append(c)
   except Exception:pass
  return " ".join(ts),ok
 except Exception:return "",[]
def uia_texts(h):
 try:
  from pywinauto import Desktop
  w=Desktop(backend="uia").window(handle=h); ts=[w.window_text() or ""]
  for c in w.descendants():
   try:
    t=c.window_text() or ""
    if t:ts.append(t)
   except Exception:pass
  return ts
 except Exception:return []
def uia_in_titlebar(c,h):
 p=c.parent()
 while p is not None:
  ei=p.element_info
  if getattr(ei,"handle",None)==h:return False
  if (getattr(ei,"control_type","") or "").lower()=="titlebar":return True
  p=p.parent()
 return False
def uia_content(h):
 try:
  from pywinauto import Desktop
  w=Desktop(backend="uia").window(handle=h); bs=[]; es=0
  for c in w.descendants():
   t=(getattr(c.element_info,"control_type","") or "").lower(); tb=uia_in_titlebar(c,h)
   if t=="edit":es+=1
   elif t=="button" and not tb and c.is_visible() and c.is_enabled():bs.append(c)
  return bs,es
 except Exception:return None,None
def uia_btn_named(h,lab):
 try:
  from pywinauto import Desktop
  w=Desktop(backend="uia").window(handle=h); a=[]
  for c in w.descendants():
   try:
    if (getattr(c.element_info,"control_type","") or "").lower()=="button" and c.is_visible() and c.is_enabled() and norm(c.window_text())==lab:a.append(c)
   except Exception:pass
  return a
 except Exception:return []
def uia_yes_no(h):return uia_btn_named(h,"yes"),uia_btn_named(h,"no")
def uiacid(c):
 try:return int(getattr(c.element_info,"control_id",0) or 0)
 except Exception:return 0
def over_flags(h,p):
 if not p or os.path.basename(p).lower()!="overwrite.json":return False,False
 xs=[text(h) or ""]+[text(c,4096) or "" for c in kids(h)]+uia_texts(h)
 t="\n".join(normtxt(x).replace("\u201c",chr(34)).replace("\u201d",chr(34)) for x in xs if x)
 ex=re.search(r"^(?:confirm save as[ \t]+)?(?:(?:the|a)[ \t]+file[ \t]+(?:named[ \t]+)?)?(?:\x22overwrite(?:\.json)?\x22|'overwrite(?:\.json)?'|overwrite(?:\.json)?)[ \t]+already exists\b",t,re.M) is not None
 qu=re.search(r"\bdo you want to (?:replace|overwrite) it\b",t) is not None
 return ex,qu
def over_sem(h,p):
 ex,qu=over_flags(h,p); return ex and qu
def ctrl_counts(h,p,y,n):
 ff,pf=over_flags(h,p); wy=btn(h,(6,),"yes"); wn=btn(h,(7,),"no")
 cy=cid(wy) if wy else (uiacid(y[0]) if len(y)==1 else 0); cn=cid(wn) if wn else (uiacid(n[0]) if len(n)==1 else 0)
 log("CTRL_COUNTS",ctrl_yes=cy,ctrl_no=cn,has_yes=int(bool(y)),has_no=int(bool(n)),yes_n=len(y),no_n=len(n),has_file=int(ff),has_replace=int(pf))
def inv_uia_el(c):
 try:c.invoke(); return True
 except Exception:return False
def click_uia_btn(h,lab,tag,p,reval):
 reval(); a=uia_btn_named(h,lab)
 if len(a)!=1:
  y,n=uia_yes_no(h); ctrl_counts(h,p,y,n); fail("FAIL_BUTTON")
 b=a[0]; fail("FAIL_BUTTON") if not inv_uia_el(b) else None; log(tag,ctrl_id=uiacid(b))
def err_info(h):
 t=classic(h); ev=evof(t); ok=btn(h,(1,2),"ok"); uok=0
 if not (ev[2] and (ev[0] or ev[1]) and ok): ut,oks=uia_parts(h); ev=evof(t+" "+ut); uok=len(oks)
 return ev,ok,uok
def invoke_uia(h):
 try:
  ut,oks=uia_parts(h)
  if len(oks)!=1:return False
  try:oks[0].invoke()
  except Exception:oks[0].iface_invoke.Invoke()
  return True
 except Exception:return False
def click(h): win32gui.PostMessage(h,0x00F5,0,0)
def scan(tgt=""):
 hs=tops(); sv=[]; er=[]; ov=[]; un=[]
 for h in hs:
  if BROWSER in owners(h) and file_edit(h) and btn(h,(1,),"save") and btn(h,(2,),"cancel"):sv.append(h)
 for h in hs:
  if h in sv:continue
  oc=owners(h); bs=[s for s in sv if s in oc]
  if len(bs)==1 and tgt and os.path.basename(tgt).lower()=="overwrite.json":
   y,n=uia_yes_no(h); ok=over_sem(h,tgt)
   if len(y)==1 and len(n)==1 and ok:ov.append((h,bs[0])); continue
   ctrl_counts(h,tgt,y,n)
  if oc and BROWSER not in oc:un.append(h); continue
  ev,ok,uok=err_info(h)
  if ev[2] and (ev[0] or ev[1]) and ((ok and uok<=1) or (not ok and uok==1)):er.append((h,ev,ok,uok)); continue
  un.append(h)
 return sv,er,ov,un
def save_set():
 return [h for h in tops() if BROWSER in owners(h) and file_edit(h) and btn(h,(1,),"save") and btn(h,(2,),"cancel")]
def shell_ok(h):
 if not (h and win32gui.IsWindow(h) and win32gui.IsWindowVisible(h) and pidof(h)==MAIN and cls(h)=="#32770"):return 0,(0,)*9
 ks=kids(h); e=shell_ev(h); ss=save_set(); oc=owners(h)
 if not (len(ss)==1 and len(oc)>=2 and oc[0]==ss[0] and BROWSER in owners(ss[0]) and BROWSER in oc and not any(cls(c).lower()=="edit" for c in ks) and e[8]):return 0,e
 try:
  ub,ue=uia_content(h)
  if ub is None or ue!=0 or len(ub)!=1 or norm(ub[0].window_text())!="ok":return 0,e
  nb=[c for c in ks if cls(c).lower()=="button" and win32gui.IsWindowVisible(c) and win32gui.IsWindowEnabled(c)]
  if len(nb)>1 or (len(nb)==1 and norm(text(nb[0],128)) not in ("","ok")):return 0,e
 except Exception:return 0,e
 return ub[0],e
def unk_log(h,marked=0):
 k=kids(h); s=btn(h,(1,),"save"); e=file_edit(h); c=btn(h,(2,),"cancel"); y=btn(h,(6,),"yes"); n=btn(h,(7,),"no"); oc=owners(h); ev=err_info(h)[0]; sh=shell_ev(h); bs=[x for x in k if cls(x).lower()=="button"]; b=bs[0] if len(bs)==1 and win32gui.IsWindowVisible(bs[0]) and win32gui.IsWindowEnabled(bs[0]) and cid(bs[0]) in (1,2) and norm(text(bs[0],128))=="ok" else 0; ub,ue=uia_content(h)
 log("CTRL_COUNTS",total=len(k),edit=sum(cls(x).lower()=="edit" for x in k),button=sum(cls(x).lower()=="button" for x in k),uia_button=(-1 if ub is None else len(ub)),uia_edit=(-1 if ue is None else ue))
 log("UNKNOWN_EVIDENCE",pid_match=int(pidof(h)==MAIN),dlg32770=int(cls(h)=="#32770"),owner_present=int(bool(oc)),owner_browser=int(BROWSER in oc),owner_main=int(any(pidof(o)==MAIN for o in oc)),owner_depth=len(oc),save=int(bool(s)),save_id=cid(s),edit=int(bool(e)),edit_id=cid(e),cancel=int(bool(c)),cancel_id=cid(c),yes=int(bool(y)),no=int(bool(n)),ok=int(bool(b)),ok_id=cid(b))
 log("UNKNOWN_EVIDENCE",err_js=ev[0],err_uncaught=ev[1],err_downloads=ev[2],desktop=sh[0],documents=sh[1],downloads=sh[2],pathmiss=sh[3],location=sh[4],permission=sh[5],network=sh[6],offline=sh[7],match=sh[8],shell_ok=int(marked))
def unk_fail(h): unk_log(h,0); fail("FAIL_UNKNOWN_DIALOG")
def unk_wait(un,t0,allow=0):
 global SHELL_USED
 if not un:return None
 if len(un)!=1:unk_fail(un[0])
 h=un[0]
 if not (isinstance(t0,tuple) and len(t0)==3 and t0[0]==h):t0=(h,time.monotonic(),0.0)
 b,e=shell_ok(h)
 if not b:
  if time.monotonic()-t0[1]<0.8:return t0
  unk_fail(h)
 if not allow or SHELL_USED:unk_fail(h)
 if not t0[2]:t0=(h,t0[1],time.monotonic())
 if time.monotonic()-t0[2]<1.5:return t0
 b,e=shell_ok(h)
 if not (b and win32gui.IsWindow(h) and win32gui.IsWindowVisible(h)):unk_fail(h)
 SHELL_USED=1; unk_log(h,1)
 if isinstance(b,int):
  log("ACTION_OK",ctrl_id=cid(b)); click(b)
 else:
  bi=uiacid(b)
  if not inv_uia_el(b):unk_fail(h)
  log("ACTION_OK",ctrl_id=bi)
 wait_closed(h,4.0); return None
def loop(dl,fn,tgt=""):
 t0=None
 while time.monotonic()<dl:
  sv,er,ov,un=scan(tgt); r=fn(sv,er,ov,un)
  if r is not None:return r
  t0=unk_wait(un,t0,0); time.sleep(.1)
 fail("FAIL_TIMEOUT")
def wait_save(dl,tgt=""):
 t0=None; h0=0; sd=0.0
 while time.monotonic()<dl:
  sv,er,ov,un=scan(tgt); fail("FAIL_UNEXPECTED_DIALOG") if (er or ov or len(sv)>1) else None
  if len(sv)==1 and not un:
   if h0!=sv[0]:h0=sv[0]; sd=time.monotonic()
   elif time.monotonic()-sd>=1.0:return h0
  else:h0=0
  t0=unk_wait(un,t0,1); time.sleep(.1)
 fail("FAIL_TIMEOUT")
def wait_error(dl,tgt=""): return loop(dl,lambda sv,er,ov,un:fail("FAIL_AMBIGUOUS_DIALOG") if (ov or len(sv)>1 or len(er)>1) else ((er[0],sv[0] if sv else 0) if len(er)==1 and not un else None),tgt)
def wait_over(dl,sh,tgt): return loop(dl,lambda sv,er,ov,un:fail("FAIL_REVALIDATE") if (er or len(sv)>1 or len(ov)>1 or (sv and sv[0]!=sh)) else (ov[0][0] if (not un and sv==[sh] and len(ov)==1 and ov[0][1]==sh) else None),tgt)
def same(a,b): return os.path.normcase(os.path.normpath(a.strip().strip('"')))==os.path.normcase(os.path.normpath(b))
def reval_save(h,ed=0,p=None): sv,er,ov,un=scan(p or ""); e=file_edit(h); fail("FAIL_REVALIDATE") if (er or ov or un or sv!=[h] or not e or (ed and e!=ed) or (p is not None and not same(text(e,2048) or "",p))) else None; return e
def reval_error(h,tgt=""): sv,er,ov,un=scan(tgt); fail("FAIL_REVALIDATE") if (ov or un or len(er)!=1 or er[0][0]!=h) else None; return er[0]
def reval_over(oh,sh,ed,p,fi): sv,er,ov,un=scan(p); fail("FAIL_REVALIDATE") if (er or un or sv!=[sh] or len(ov)!=1 or ov[0]!=(oh,sh) or file_edit(sh)!=ed or not same(text(ed,2048) or "",p) or not over_sem(oh,p) or fid(p)!=fi) else None
def _char_input(ed,s):
 if not ed or not win32gui.IsWindow(ed) or cls(ed).lower()!="edit" or not win32gui.IsWindowVisible(ed) or not win32gui.IsWindowEnabled(ed): return 0
 if not isinstance(s,str) or not s or not os.path.isabs(s) or not s.isascii(): return 0
 if any(ord(c)<32 or ord(c)>126 for c in s): return 0
 if msg(ed,0x0007,0,0,300) is None: return 0
 if msg(ed,0x00B1,0,-1,300) is None: return 0
 n=0
 for ch in s:
  if msg(ed,0x0102,ord(ch),1,300) is None: return 0
  n+=1
 return n
def set_target(h,p):
 fail("FAIL_EDIT") if not h or not win32gui.IsWindow(h) else None
 ed=file_edit(h); fail("FAIL_EDIT") if not ed else None
 fail("FAIL_EDIT") if not win32gui.IsWindow(ed) or not win32gui.IsWindowVisible(ed) or not win32gui.IsWindowEnabled(ed) or cls(ed).lower()!="edit" or pidof(ed)!=pidof(h) or not win32gui.IsChild(h,ed) else None
 n=_char_input(ed,p); fail("FAIL_EDIT") if n!=len(p) else None
 time.sleep(.15); g=text(ed,2048); e2=file_edit(h)
 fail("FAIL_EDIT") if not e2 or e2!=ed or not win32gui.IsWindow(e2) or not win32gui.IsChild(h,e2) or pidof(e2)!=pidof(h) or g is None or not os.path.isabs(g.strip().strip('"')) or not same(g,p) else None
 log("CTRL_COUNTS",edit_id=cid(ed),char_input=n); return ed
def wait_closed(h,to=8):
 end=time.monotonic()+to
 while time.monotonic()<end and win32gui.IsWindow(h) and win32gui.IsWindowVisible(h):time.sleep(.08)
 fail("FAIL_CLOSE") if win32gui.IsWindow(h) and win32gui.IsWindowVisible(h) else None
def click_btn(h,ids,lab,tag,reval):
 b=btn(h,ids,lab); fail("FAIL_BUTTON") if not b else None; reval(); b2=btn(h,ids,lab); fail("FAIL_BUTTON") if b2!=b else None; log(tag,ctrl_id=cid(b2)); click(b2)
def lf(p):
 try:st=os.lstat(p)
 except OSError:return None
 return None if stat.S_ISLNK(st.st_mode) or (getattr(st,"st_file_attributes",0)&0x400) else st
def fid(p):
 st=lf(p)
 if not st or not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or not st.st_ino:return None
 return (int(st.st_dev),int(st.st_ino),int(st.st_nlink),int(st.st_size),int(st.st_mtime_ns),int(st.st_ctime_ns))
def path_ok(p,act):
 base=os.environ.get("RUNNER_TEMP")
 if not base or not os.path.isabs(base) or not os.path.isabs(p):return False
 if any(x in ("",".","..") for x in p.replace("/","\\").split("\\")):return False
 b=os.path.abspath(base); q=os.path.abspath(p)
 try:parts=os.path.relpath(q,b).split(os.sep)
 except Exception:return False
 if len(parts)!=3 or not re.fullmatch(r"moyu-cell-\d{2}-[A-Za-z0-9_-]{4,32}",parts[0]) or parts[1].lower()!="out":return False
 try:cwd=os.path.abspath(os.getcwd())
 except Exception:return False
 if os.path.normcase(os.path.basename(cwd))=="out":cwd=os.path.dirname(cwd)
 try:cparts=os.path.relpath(cwd,b).split(os.sep)
 except Exception:return False
 if len(cparts)!=1 or os.path.normcase(cparts[0])!=os.path.normcase(parts[0]) or not re.fullmatch(r"moyu-cell-\d{2}-[A-Za-z0-9_-]{4,32}",cparts[0]):return False
 nm={"save":{"native.txt","native.json"},"cancel":{"native.txt","native.json"},"error":{"error.txt"},"overwrite-no":{"overwrite.json"},"overwrite-yes":{"overwrite.json"}}
 if parts[2].lower() not in nm.get(act,()):return False
 cell=os.path.join(b,parts[0]); out=os.path.join(cell,"out"); bs=lf(b); cs=lf(cell); ds=lf(out)
 if not bs or not cs or not ds or not all(stat.S_ISDIR(x.st_mode) for x in (bs,cs,ds)):return False
 t=os.path.join(out,parts[2]); ex=os.path.lexists(t)
 if ex:
  st=lf(t)
  if not st or not stat.S_ISREG(st.st_mode) or st.st_nlink!=1:return False
 return ex if act in ("overwrite-no","overwrite-yes") else not ex
def do_save(dl,p):
 h=wait_save(dl,p); ed=set_target(h,p); click_btn(h,(1,),"save","ACTION_SAVE",lambda:reval_save(h,ed,p)); wait_closed(h); log("TIMING_CLOSED",closed=1)
def do_cancel(dl,p):
 h=wait_save(dl,p); click_btn(h,(2,),"cancel","ACTION_CANCEL",lambda:reval_save(h)); wait_closed(h); log("TIMING_CLOSED",closed=1)
def do_over(dl,p,yes):
 fi=fid(p); fail("FAIL_PATH") if not fi else None
 h=wait_save(dl,p); ed=set_target(h,p); click_btn(h,(1,),"save","ACTION_SAVE",lambda:reval_save(h,ed,p)); oh=wait_over(dl,h,p)
 reval_over(oh,h,ed,p,fi); y,n=uia_yes_no(oh)
 if len(y)!=1 or len(n)!=1:ctrl_counts(oh,p,y,n); fail("FAIL_BUTTON")
 log("WINDOW_OVERWRITE",ctrl_yes=uiacid(y[0]),ctrl_no=uiacid(n[0]))
 if yes:
  click_uia_btn(oh,"yes","ACTION_YES",p,lambda:reval_over(oh,h,ed,p,fi)); wait_closed(oh); wait_closed(h)
 else:
  click_uia_btn(oh,"no","ACTION_NO",p,lambda:reval_over(oh,h,ed,p,fi)); wait_closed(oh); time.sleep(.1); reval_save(h,ed,p)
  click_btn(h,(2,),"cancel","ACTION_CANCEL",lambda:reval_save(h,ed,p)); wait_closed(h); fail("FAIL_REVALIDATE") if fid(p)!=fi else None
 log("TIMING_CLOSED",closed=1)
def do_error(dl,p):
 (h,ev,ok,uok),_=wait_error(dl,p); log("WINDOW_ERROR",ctrl_id=cid(ok) if ok else 0,pid_match=1,owner_present=int(bool(owners(h))),uia=int(not ok and uok==1)); log("EVIDENCE",js=ev[0],uncaught=ev[1],downloads=ev[2])
 time.sleep(32.0 if os.environ.get("MOYU_REAL_HOLD")=="1" else 2.0); h,ev,ok,uok=reval_error(h,p)
 if ok:
  b=btn(h,(1,2),"ok"); fail("FAIL_BUTTON") if not b or b!=ok else None; log("ACTION_OK",ctrl_id=cid(b)); click(b)
 else:
  fail("FAIL_BUTTON") if uok!=1 or not invoke_uia(h) else None; log("ACTION_OK",ctrl_id=0)
 wait_closed(h); ec=now_ms(); end=time.monotonic()+7.0; t0=None; sh=0; un=[]; h0=0; sd=0.0; seen=0
 while time.monotonic()<end:
  sv,er,ov,un=scan(p); fail("FAIL_UNEXPECTED_DIALOG") if er or ov or len(sv)>1 else None; seen=1 if sv or un else seen
  if len(sv)==1 and not un:
   if h0!=sv[0]:h0=sv[0]; sd=time.monotonic()
   elif time.monotonic()-sd>=1.0:sh=sv[0]; break
  else:h0=0
  t0=unk_wait(un,t0,int(len(sv)==1)); time.sleep(.1)
 if not sh and seen:
  if un:unk_fail(un[0])
  fail("FAIL_NEXT_DIALOG_UNCONFIRMED")
 log("NEXT_DIALOG",present=int(bool(sh)))
 if sh:
  click_btn(sh,(2,),"cancel","ACTION_CANCEL",lambda:reval_save(sh)); wait_closed(sh)
 log("TIMING_ERROR_CLOSED",error_ms=ec,next_dialog=int(bool(sh)))
def main():
 global MAIN,BROWSER
 if len(sys.argv)!=5:fail("FAIL_ARGS")
 try:MAIN=int(sys.argv[1]); BROWSER=int(sys.argv[2])
 except Exception:fail("FAIL_ARGS")
 act=sys.argv[3]; p=sys.argv[4]
 if act not in ("error","save","cancel","overwrite-no","overwrite-yes") or MAIN<=0 or BROWSER<=0 or not win32gui.IsWindow(BROWSER) or pidof(BROWSER)!=MAIN:fail("FAIL_ARGS")
 if not path_ok(p,act):fail("FAIL_PATH")
 log("STAGE_START"); dl=START+25.0
 if act=="error":do_error(dl,p)
 elif act=="save":do_save(dl,p)
 elif act=="cancel":do_cancel(dl,p)
 else:do_over(dl,p,act=="overwrite-yes")
 log("EXIT",result=0)
try:main()
except SystemExit:raise
except Exception:fail("FAIL_UNKNOWN")
