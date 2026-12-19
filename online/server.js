// Servidor da loja + API do painel (sem dependências externas)
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const base=process.env.DATA_DIR||process.env.PORTABLE_EXECUTABLE_DIR||__dirname;fs.mkdirSync(base,{recursive:true});
const DB=path.join(base,'data.json');
let db=fs.existsSync(DB)?JSON.parse(fs.readFileSync(DB)):{
  products:[{id:1,name:'Produto exemplo',price:49.9,desc:'Descrição do produto',img:''}],
  orders:[],logs:[],
  users:[{email:process.env.OWNER_EMAIL||'seuemail@gmail.com',code:process.env.OWNER_CODE||'admin123',owner:true}] // TROQUE e-mail e código
};
db.settings=db.settings||{nome:'Nexus Loja',cor:'#2563eb',fundo:'#f4f5f7',fundoImg:'',fonte:'Inter, system-ui, sans-serif',banner:'Bem-vindo à nossa loja',bannerImg:''};
const save=()=>{try{fs.writeFileSync(DB,JSON.stringify(db,null,1))}catch(e){console.error('Erro ao salvar:',e.message)}};
const log=(t,d)=>{db.logs.unshift({t,d,at:Date.now()});db.logs=db.logs.slice(0,1000);save()};
const send=(r,c,o)=>{r.writeHead(c,{'Content-Type':'application/json'});r.end(JSON.stringify(o))};
const pub=o=>({id:o.id,name:o.name,status:o.status,total:o.total,items:o.items,msgs:o.msgs,url:o.status==='pago'?'':o.pay});
const brl=n=>'R$ '+n.toFixed(2).replace('.',',');

const BASE=(process.env.BASE_URL||'').replace(/\/$/,'');
async function mpPref(o,items){try{const r=await(await fetch('https://api.mercadopago.com/checkout/preferences',{method:'POST',headers:{Authorization:'Bearer '+process.env.MP_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({items:items.map(i=>({title:i.name,quantity:i.qty,unit_price:i.price,currency_id:'BRL'})),external_reference:o.id,notification_url:BASE+'/api/webhook',back_urls:{success:BASE+'/#pedido='+o.id,failure:BASE+'/#pedido='+o.id,pending:BASE+'/#pedido='+o.id},auto_return:'approved'})})).json();o.pay=r.init_point}catch(e){log('erro_mercadopago',e.message)}}
function approve(o){
  if(o.status==='pago')return;
  o.status='pago';o.paidAt=Date.now();
  o.msgs.push({from:'sistema',at:Date.now(),text:'Consultamos que seu pagamento foi aprovado! Este canal é onde você falará com nossos atendentes e saberá que horas pode retirar seu produto na loja.'});
  log('pagamento_aprovado',`Pedido ${o.id.slice(0,6)} de ${o.name} (${o.email}) – ${brl(o.total)}`);
}
function stats(){
  const n=new Date(),m0=new Date(n.getFullYear(),n.getMonth(),1).getTime();
  const w0=new Date(n.getFullYear(),n.getMonth(),n.getDate()-((n.getDay()+6)%7)).getTime();
  const sum=t=>{const l=db.orders.filter(o=>o.status==='pago'&&o.paidAt>=t);return{total:l.reduce((a,o)=>a+o.total,0),qtd:l.length}};
  return{semana:sum(w0),mes:sum(m0)};
}
const auth=q=>{const [e,c]=(q.headers['x-auth']||':').split(':');return db.users.find(u=>u.email.toLowerCase()===(e||'').toLowerCase()&&u.code===c)};
const types={'.html':'text/html;charset=utf-8','.js':'text/javascript','.css':'text/css'};

http.createServer((q,r)=>{
  let b='';q.on('data',c=>b+=c);q.on('end',async()=>{
    const p=new URL(q.url,'http://x').pathname,m=q.method;let d={};try{d=JSON.parse(b||'{}')}catch{}
    try{
      if(p==='/api/settings')return send(r,200,db.settings);
      if(p==='/api/products')return send(r,200,db.products);
      if(p==='/api/checkout'&&m==='POST'){
        const items=(d.items||[]).map(i=>{const pr=db.products.find(x=>x.id===i.id);return pr&&{id:pr.id,name:pr.name,price:pr.price,qty:Math.max(1,+i.qty||1)}}).filter(Boolean);
        if(!items.length||!d.name||!d.email)return send(r,400,{error:'dados inválidos'});
        const o={id:crypto.randomBytes(12).toString('hex'),name:d.name,email:d.email,items,total:items.reduce((a,i)=>a+i.price*i.qty,0),status:'pendente',createdAt:Date.now(),msgs:[]};
        db.orders.push(o);if(process.env.MP_TOKEN)await mpPref(o,items);log('pedido_criado',`Pedido ${o.id.slice(0,6)} de ${o.name} – ${brl(o.total)} (aguardando pagamento)`);
        return send(r,200,pub(o));
      }
      let mt=p.match(/^\/api\/(order|pay|chat)\/(\w+)$/);
      if(mt){
        const o=db.orders.find(x=>x.id===mt[2]);if(!o)return send(r,404,{error:'pedido não encontrado'});
        if(mt[1]==='pay'&&m==='POST'){if(process.env.MP_TOKEN||(process.env.PORT&&process.env.SIMULAR!=='1'))return send(r,403,{error:'use o pagamento online'});approve(o);save();return send(r,200,pub(o))} // SIMULADO: troque pelo gateway real
        if(mt[1]==='chat'&&m==='POST'){if(o.status!=='pago')return send(r,403,{error:'pagamento pendente'});o.msgs.push({from:'cliente',at:Date.now(),text:String(d.text).slice(0,1000)});log('mensagem_cliente',`${o.name}: ${String(d.text).slice(0,80)}`);return send(r,200,pub(o))}
        return send(r,200,pub(o));
      }
      if(p==='/api/webhook'&&m==='POST'){ // gateway real chama aqui: {"id":"<id do pedido>"}
        const pid=(d.data&&d.data.id)||new URL(q.url,'http://x').searchParams.get('data.id');
        if(process.env.MP_TOKEN&&pid){const pay=await(await fetch('https://api.mercadopago.com/v1/payments/'+pid,{headers:{Authorization:'Bearer '+process.env.MP_TOKEN}})).json();
          const o=db.orders.find(x=>x.id===pay.external_reference);if(o&&pay.status==='approved'&&Math.abs(pay.transaction_amount-o.total)<0.01){approve(o);save()}}
        return send(r,200,{ok:1});
      }
      if(p.startsWith('/api/admin/')){
        const u=auth(q);if(!u)return send(r,401,{error:'acesso negado'});
        if(p==='/api/admin/me')return send(r,200,{email:u.email,owner:!!u.owner});
        if(p==='/api/admin/settings'&&m==='POST'){Object.assign(db.settings,d);log('aparencia_alterada',u.email);return send(r,200,db.settings)}
        if(p==='/api/admin/stats')return send(r,200,stats());
        if(p==='/api/admin/logs')return send(r,200,db.logs.slice(0,200));
        if(p==='/api/admin/orders')return send(r,200,db.orders.slice().reverse());
        mt=p.match(/^\/api\/admin\/reply\/(\w+)$/);
        if(mt){const o=db.orders.find(x=>x.id===mt[1]);o.msgs.push({from:'atendente',at:Date.now(),text:String(d.text).slice(0,1000)});log('resposta_atendente',`${u.email} → ${o.name}`);return send(r,200,{ok:1})}
        if(p==='/api/admin/product'&&m==='POST'){db.products.push({id:Date.now(),name:d.name,price:+d.price,desc:d.desc||'',img:d.img||''});log('produto_adicionado',d.name);return send(r,200,{ok:1})}
        if(p==='/api/admin/product'&&m==='DELETE'){db.products=db.products.filter(x=>x.id!==d.id);log('produto_removido',String(d.id));return send(r,200,{ok:1})}
        if(!u.owner)return send(r,403,{error:'só o dono'});
        if(p==='/api/admin/users'&&m==='GET')return send(r,200,db.users.map(x=>({email:x.email,owner:!!x.owner})));
        if(p==='/api/admin/users'&&m==='POST'){const code=crypto.randomBytes(4).toString('hex');db.users.push({email:d.email,code});log('acesso_criado',d.email);return send(r,200,{email:d.email,code})}
        if(p==='/api/admin/users'&&m==='DELETE'){db.users=db.users.filter(x=>x.owner||x.email!==d.email);log('acesso_removido',d.email);return send(r,200,{ok:1})}
        return send(r,404,{});
      }
      const f=path.join(__dirname,'public',p==='/'?'index.html':p);
      if(f.startsWith(path.join(__dirname,'public'))&&fs.existsSync(f)){r.writeHead(200,{'Content-Type':types[path.extname(f)]||'text/plain'});return r.end(fs.readFileSync(f))}
      r.writeHead(404);r.end('404');
    }catch(e){send(r,500,{error:e.message})}
    save();
  });
}).listen(process.env.PORT||3000,'0.0.0.0',()=>console.log('Loja: http://localhost:3000  |  Painel: http://localhost:3000/admin.html'));
