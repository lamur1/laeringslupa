# Lager en kopi av popup.html med etterlignet chrome.*, og prøver knapp og minstetall. Bruk: python3 test/popup.py <utmappe>
import sys,os
rot=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..')
h=open(rot+'/popup.html',encoding='utf-8').read()
mock="""<base href="file://%s/"><script>const L={videoMinst:{7:4}};const g=(k,cb)=>{let u={};if(typeof k==='string')u[k]=L[k];else for(const n in k||{})u[n]=n in L?L[n]:k[n];cb&&cb(u)};
window.chrome={storage:{sync:{get:g,set:(o,c)=>{Object.assign(L,o);c&&c()}},local:{get:(k,cb)=>cb({}),set(){},remove(){}}},tabs:{query:(q,cb)=>cb([{id:1,url:'https://x/courses/571/gradebook'}]),sendMessage(){},reload(){}},runtime:{sendMessage(){},lastError:null,getManifest:()=>({version:'x'})}};
addEventListener('load',()=>{const f=document.getElementById('video-minst'),t=document.getElementById('toggle-video'),r=[t.checked,f.value];t.click();f.value='5';f.dispatchEvent(new Event('input'));r.push(L.showVideoCount,JSON.stringify(L.videoMinst));f.value='';f.dispatchEvent(new Event('input'));r.push(JSON.stringify(L.videoMinst));f.value='5';f.dispatchEvent(new Event('input'));document.title='RES '+JSON.stringify(r);t.closest('.section').scrollIntoView({block:'center'})});</script>"""%os.path.abspath(rot)
open(sys.argv[1]+'/popup_test.html','w',encoding='utf-8').write(h.replace('<head>','<head>'+mock,1))
