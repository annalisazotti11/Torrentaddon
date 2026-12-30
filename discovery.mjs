import {invitations} from './invitations.mjs';
import {findTitles} from './finder.mjs';
import {recordViewing, suggestions, clearViewing} from './recommend.mjs';

const version='1.0.1';
const types=['movie','series'];
const safeHeaders={
  'Cache-Control':'private, no-store', 'Referrer-Policy':'no-referrer',
  'X-Robots-Tag':'noindex, nofollow', 'X-Content-Type-Options':'nosniff',
  'Access-Control-Allow-Origin':'*'
};
const response=(body={},status=200)=>Response.json(body,{status,headers:safeHeaders});
const missing=()=>response({},404);
const html=(text)=>new Response('<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Scelti per te</title><style>body{background:#12141d;color:white;font:18px/1.6 system-ui;max-width:38em;padding:1.6em;margin:auto}button{background:#ffbb60;color:#211b14;font:inherit;border:0;border-radius:.6em;padding:.6em 1em}</style><main>'+text+'</main></html>',{headers:{...safeHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"}});

function manifest(personal) {
  const events=['player','library'].map(name=>({name,types,idPrefixes:['tt']}));
  const home=types.map(type=>({type,id:'picks-'+type,name:type==='movie'?'Film scelti per te':'Serie scelte per te'}));
  const search={id:'find',name:'Registi, attori e storie',type:'other',extra:[{name:'search',isRequired:true}],extraSupported:['search'],extraRequired:['search']};
  const description='Ricerca per persone, trame e somiglianze. Le richieste descrittive possono usare Workers AI.';
  return {version,id:personal?'org.deepsearch.picks':'org.deepsearch.find',
    name:personal?'Scelti per te':'Registi, attori e storie',
    description:personal?description+' Riceve eventi del lettore e della libreria. Salva su Cloudflare per 90 giorni ID e data dei titoli visti almeno all’85% o segnati come visti. Cinemeta riceve gli ID per i metadati. Usa un solo profilo per indirizzo.':description,
    types:[...types,'other'],resources:['catalog',...(personal?events:[])],catalogs:[search,...(personal?home:[])]};
}

async function digest(key){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
function extras(raw){
  if (!raw) return new URLSearchParams();
  if (!raw.includes('=')) raw=decodeURIComponent(raw);
  return new URLSearchParams(raw);
}
// Fixed deployment smoke check. No client input, credentials, personal KV or AI.
async function demo(url) {
  const local=globalThis.caches?.default;
  const key=url.origin+'/discovery/demo?v='+version;
  const cached=await local?.match(key);
  if(cached) return cached;
  const queries=['film di Nolan','Checco Zalone','iceberg ship'];
  const sample={TRACK_CACHE:{list:async({prefix})=>({list_complete:true,keys:[
    {name:prefix+'movie:tt0816692',expiration:Math.floor(Date.now()/1000)+89*86400}
  ]})}};
  const [movies,series,...rows]=await Promise.all([
    ...types.map(type=>suggestions({env:sample,profile:'00',type})),
    ...queries.map(query=>findTitles({query}))
  ]);
  const body={version,examples:rows.map((row,i)=>({query:queries[i],titles:row.map(m=>m.name)})),
    sampleRecommendations:{movie:movies.length,series:series.length}};
  const result=Response.json(body,{headers:{'Cache-Control':'public, max-age=900','X-Robots-Tag':'noindex'}});
  try {await local?.put(key,result.clone())}catch{}
  return result;
}
export async function discovery(request,env) {
  const url=new URL(request.url);
  const read=request.method==='GET';
  if(read && url.pathname==='/discovery/demo' && (!url.search || url.search==='?v='+version))return demo(url);
  if(read && url.pathname==='/discovery/status')return response({version,service:'Scelti per te'});
  if(request.method==='OPTIONS')return response();
  if(!read && request.method!=='POST')return response({},405);
  const match=url.pathname.match(/^\/discovery\/([a-zA-Z0-9_-]{43})\/(.{1,4096})$/);
  if(!match || url.search) return missing();
  const [,token,path]=match;
  const profile=await digest(token);
  const access=env.DISCOVERY_INVITES==null?invitations:JSON.parse(env.DISCOVERY_INVITES);
  const mode=access[profile];
  if(mode!=='profile' && mode!=='search')return missing();
  const personal=mode==='profile';
  if(path==='manage' && personal){
    if(read)return html('<h1>Riparti da zero</h1><p>Puoi cancellare solo i dati delle preferenze creati da questo componente per il profilo associato. La cronologia originale di Nuvio resta invariata. Per interrompere la raccolta rimuovi l’add-on da Nuvio.</p><form method="post"><button name="reset" value="yes">Cancella le preferenze di questo profilo</button></form>');
    if(request.headers.get('Origin')!==url.origin ||
       request.headers.get('Content-Type')?.split(';')[0]!=='application/x-www-form-urlencoded' ||
       Number(request.headers.get('Content-Length'))>32 || (await request.text())!=='reset=yes') return response({},403);
    await clearViewing({env,profile});
    return html('<h1>Preferenze cancellate</h1><p>L’aggiornamento può richiedere qualche minuto.</p>');
  }
  if(!read)return response({},405);
  if(path==='manifest.json')return response(manifest(personal));
  const route=path.match(/^(catalog|player|library)\/(movie|series|other)\/([^/]+?)(?:\/([^/]+))?\.json$/);
  if(!route)return missing();
  const [,resource,type,rawId,rawExtra]=route;
  let id,extra;
  try {id=decodeURIComponent(rawId);extra=extras(rawExtra)}catch{return response({},400)}
  if(resource!=='catalog'){
    if(!personal || !types.includes(type) || !extra.has('action'))return missing();
    await recordViewing({env,profile,resource,type,id,extra});
    return response();
  }
  let metas=[];
  if(Number(extra.get('skip')||0)!==0)return response({metas});
  if(type==='other' && id==='find'){
    const query=extra.get('search');
    if(query && query.length<=125)metas=await findTitles({env,query}).catch(()=>[]);
  }else if(personal && types.includes(type) && id==='picks-'+type && !extra.has('search')){
    metas=await suggestions({env,profile,type}).catch(()=>[]);
  }else return missing();
  return response({metas});
}
