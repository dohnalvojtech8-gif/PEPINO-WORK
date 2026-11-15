import {createClient} from 'npm:@supabase/supabase-js@2.108.2';
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type','Access-Control-Allow-Methods':'POST, OPTIONS'};
const reply=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});
const email=(username:string)=>username.toLowerCase()+'@pepino-work.invalid';
Deno.serve(async(req:Request)=>{
 if(req.method==='OPTIONS')return new Response('ok',{headers:cors});
 if(req.method!=='POST')return reply({error:'Použijte POST.'},405);
 const admin=createClient(Deno.env.get('SUPABASE_URL')!,Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,{auth:{persistSession:false,autoRefreshToken:false}});
 try{
 const body=await req.json();
 if(body.action==='setup-owner'){
  if(typeof body.token!=='string'||body.token.length<40||typeof body.password!=='string'||body.password.length<6)return reply({error:'Neplatný požadavek.'},400);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.token));const hash=Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,'0')).join('');
  const {data:setup,error:claimError}=await admin.from('owner_setup').update({used_at:new Date().toISOString()}).eq('id',true).eq('token_hash',hash).is('used_at',null).gt('expires_at',new Date().toISOString()).select('username').maybeSingle();
  if(claimError||!setup)return reply({error:'Odkaz pro nastavení je neplatný nebo byl použit.'},403);
  const {data:created,error}=await admin.auth.admin.createUser({email:email(setup.username),password:body.password,email_confirm:true});
  if(error){await admin.from('owner_setup').update({used_at:null}).eq('id',true).eq('token_hash',hash);return reply({error:'Účet se nepodařilo založit.'},400);}
  const {error:profileError}=await admin.from('profiles').insert({id:created.user.id,name:'Pepa',username:setup.username,account_role:'owner',job_title:'Majitel',color:'green'});
  if(profileError){await admin.auth.admin.deleteUser(created.user.id);await admin.from('owner_setup').update({used_at:null}).eq('id',true).eq('token_hash',hash);return reply({error:'Profil se nepodařilo založit.'},400);}
  return reply({ok:true});
 }
 const token=req.headers.get('Authorization')?.replace(/^Bearer\s+/i,'');
 if(!token)return reply({error:'Přihlaste se.'},401);
 const {data:{user},error:authError}=await admin.auth.getUser(token);
 if(authError||!user)return reply({error:'Přihlášení vypršelo.'},401);
 const {data:owner}=await admin.from('profiles').select('account_role').eq('id',user.id).single();
 if(owner?.account_role!=='owner')return reply({error:'Tato akce je dostupná pouze majiteli.'},403);
 const {name,role,color,id}=body;const username=String(body.username||'').trim().toLowerCase();
 if(typeof name!=='string'||!name.trim()||name.trim().length>120||!/^[-a-z0-9._]{3,50}$/.test(username)||typeof role!=='string'||role.length>150||!['green','orange','purple','blue'].includes(color))return reply({error:'Zkontrolujte údaje zaměstnance.'},400);
 if(body.action==='create-employee'){
  if(typeof body.password!=='string'||body.password.length<6)return reply({error:'Heslo musí mít alespoň 6 znaků.'},400);
  const {data:created,error}=await admin.auth.admin.createUser({email:email(username),password:body.password,email_confirm:true});
  if(error)return reply({error:'Účet nelze vytvořit. Přihlašovací jméno může být obsazené nebo heslo nesplňuje pravidla.'},400);
  const {error:insertError}=await admin.from('profiles').insert({id:created.user.id,name:name.trim(),username,account_role:'employee',job_title:role.trim(),color});
  if(insertError){await admin.auth.admin.deleteUser(created.user.id);return reply({error:'Profil nelze uložit.'},400);}
  return reply({ok:true,id:created.user.id});
 }
 if(body.action==='update-employee'){
  const {data:target}=await admin.from('profiles').select('id,username').eq('id',id).eq('account_role','employee').single();
  if(!target)return reply({error:'Zaměstnanec neexistuje.'},404);
  // Login names are immutable to keep Auth and profiles consistent.
  if(target.username!==username)return reply({error:'Přihlašovací jméno nelze změnit.'},400);
  const {error}=await admin.from('profiles').update({name:name.trim(),job_title:role.trim(),color}).eq('id',id).eq('account_role','employee');
  if(error)return reply({error:'Změny nelze uložit.'},400);
  return reply({ok:true});
 }
 return reply({error:'Neznámá akce.'},400);
 }catch{return reply({error:'Požadavek se nepodařilo zpracovat.'},500);}
});
