import {lazy,Suspense,useEffect,useMemo,useRef,useState} from 'react';
import {WorkspaceProvider,WorkspaceApplication,WorkspaceErrorBoundary,isChunkLoadError,useFocusTrap} from '@alpha03123/vsummary-workspace-ui';
import {createLocalHost} from './local-features/workspace/localHost';
import {EXAMPLE_HASH_PREFIX} from './local-features/examples/ExampleCards';
const WorkspaceVideoScopeEmbed=lazy(()=>import('./local-features/workspace/ui/WorkspaceVideoScopeEmbed').then((module)=>({default:module.WorkspaceVideoScopeEmbed})));
const MotionShowcase=import.meta.env.DEV?lazy(()=>import('./dev/MotionShowcase').then((module)=>({default:module.MotionShowcase}))):null;

function defaultReloadPage(){
 if(typeof window!=='undefined') window.location.reload();
}

function useHash(){
 const [hash,setHash]=useState(()=>window.location.hash);
 useEffect(()=>{
  const update=()=>setHash(window.location.hash);
  window.addEventListener('hashchange',update);
  return ()=>window.removeEventListener('hashchange',update);
 },[]);
 return hash;
}

function closeExample(){
 window.history.replaceState(null,'',window.location.pathname+window.location.search);
 window.dispatchEvent(new HashChangeEvent('hashchange'));
}

function AppLoading({label}){
 return <div role="status" className="flex min-h-screen w-full items-center justify-center bg-canvas px-6 text-sm font-medium text-subtle">{label}</div>;
}

function ExampleLoading(){
 return <div role="status" className="fixed inset-0 z-[70] flex items-center justify-center bg-canvas px-6 text-sm font-medium text-subtle">正在加载示例…</div>;
}

function ExampleErrorFallback({error,onClose,onRetry,onReload}){
 const dialogRef=useRef(null);
 const chunkError=isChunkLoadError(error);
 useFocusTrap(dialogRef,true,{focusFirstField:false});
 function handleKeyDown(event){
  if(event.key!=='Escape'||event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  onClose();
 }
 return <main ref={dialogRef} onKeyDown={handleKeyDown} className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-canvas p-6 text-strong" role="dialog" aria-modal="true" aria-label="示例加载失败">
  <div role="alert" className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-center shadow-sm">
   <p className="text-base font-semibold text-strong">示例加载失败</p>
   <p className="mt-2 text-sm text-subtle">{chunkError?'示例资源加载失败，可能是网络中断或应用已更新。':'这个示例暂时无法打开，可以重试或返回视频库。'}</p>
   <div className="mt-5 flex items-center justify-center gap-2">
    <button type="button" onClick={onClose} className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-subtle transition-colors hover:bg-soft hover:text-strong">返回</button>
    <button type="button" onClick={onRetry} className="rounded-lg border border-line px-4 py-2 text-sm font-semibold text-subtle transition-colors hover:bg-soft hover:text-strong">重试</button>
    <button type="button" onClick={onReload} className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-on-accent transition-colors hover:bg-accent/90">刷新页面</button>
   </div>
  </div>
 </main>;
}

export function App({reloadPage:reload=defaultReloadPage}={}){
 const [host]=useState(createLocalHost);
 const hash=useHash();
 const [examplePageAttempt,setExamplePageAttempt]=useState(0);
 // Recreate the lazy component on retry: React.lazy caches a rejected import
 // forever, so resetting the boundary alone would rethrow the stale error.
 const ExamplePage=useMemo(()=>lazy(()=>import('./local-features/examples/ExamplePage')),[examplePageAttempt]);
 const embedded=new URLSearchParams(window.location.search).get('embed')==='video-scope';
 const exampleSlug=hash.startsWith(EXAMPLE_HASH_PREFIX)?hash.slice(EXAMPLE_HASH_PREFIX.length).match(/^[a-z0-9-]+/)?.[0]??null:null;
 const showMotionShowcase=MotionShowcase!==null&&hash==='#test';
 return <WorkspaceProvider host={host}>
  <WorkspaceErrorBoundary variant="page">
   {showMotionShowcase?<Suspense fallback={<AppLoading label="正在加载动效预览…"/>}><MotionShowcase/></Suspense>
    :embedded?<Suspense fallback={<AppLoading label="正在加载视频工作区…"/>}><WorkspaceVideoScopeEmbed Effects={host.EmbedEffects}/></Suspense>
    :<WorkspaceApplication/>}
   {exampleSlug&&!embedded?<WorkspaceErrorBoundary resetKeys={[exampleSlug,examplePageAttempt]} fallback={({error,reset})=><ExampleErrorFallback error={error} onClose={closeExample} onRetry={()=>{setExamplePageAttempt((attempt)=>attempt+1);reset();}} onReload={reload}/>}>
    <Suspense fallback={<ExampleLoading/>}><ExamplePage slug={exampleSlug} onClose={closeExample}/></Suspense>
   </WorkspaceErrorBoundary>:null}
  </WorkspaceErrorBoundary>
 </WorkspaceProvider>;
}
