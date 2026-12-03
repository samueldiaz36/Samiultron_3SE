'use strict';
/* =====================================================================
   NÚCLEO: estado, parámetros, simulación y capa de comunicación.
   Para conectar con la ESP32 solo hay que usar applyMessage() (entrada)
   y send() (salida); el resto de la interfaz solo lee el objeto S.
   ===================================================================== */
const $=(s,r=document)=>r.querySelector(s), $$=(s,r=document)=>Array.from(r.querySelectorAll(s));
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v)), lerp=(a,b,t)=>a+(b-a)*t;
const f0=v=>String(Math.round(v)), f1=v=>Number(v).toFixed(1);
const wrap180=a=>{while(a>180)a-=360;while(a<-180)a+=360;return a};
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

/* ---------- Parámetros (valores por defecto = los del firmware) ---------- */
const DEF={K_ACC:.02,TOL_GRAVEDAD:.15,ESCALA_BASE:1,LIMITE_BASE_DEG:90,ZONA_MUERTA_DEG:1.5,SENTIDO:1,RETARDO_MIN_US:1200,ACEL_US:20,PASOS_RAMPA:150,
 CODO_ANG_EXTENDIDO:0,CODO_ANG_FLEXIONADO:135,CODO_SENTIDO:1,CODO_INICIO_DEG:5,CODO_ENTRADA_MAX_DEG:90,CODO_ZONA_MUERTA_DEG:2,CODO_VEL_MAX_DPS:150,
 UMBRAL_ON:35,UMBRAL_OFF:20,FILTRO_ALPHA:.30,CERRADO_MIN_MS:150,SALUDO_CODO:90,SALUDO_AMP:30,SALUDO_HZ:1};
const PARAM_GROUPS=[
 ['Giroscopios y filtro',[['K_ACC','Peso del acelerómetro',.01,.05,.005,'0,01–0,05'],['TOL_GRAVEDAD','Tolerancia de gravedad (g)',.05,.3,.01,'ignora el acelerómetro si se aleja de 1 g']]],
 ['Muñeca (paso a paso)',[['ESCALA_BASE','Escala de giro',.5,2,.05,'grados de muñeca por grado de giro'],['LIMITE_BASE_DEG','Límite (±°)',10,90,1,'tope duro 90°'],['ZONA_MUERTA_DEG','Zona muerta (°)',0,5,.1,'evita el temblor'],['SENTIDO','Sentido',-1,1,2,'+1 / −1'],['RETARDO_MIN_US','Retardo mínimo (µs)',1000,3000,50,'sube si se salta pasos'],['ACEL_US','Aceleración (µs)',5,100,5,'avanzado'],['PASOS_RAMPA','Pasos de rampa',50,400,10,'avanzado']]],
 ['Codo (servo)',[['CODO_ANG_FLEXIONADO','Ángulo flexionado (°)',90,135,1,'rango físico del servo 0–135°'],['CODO_INICIO_DEG','Inicio de flexión (°)',0,30,1,'cuánto sube el brazo antes de empezar'],['CODO_ENTRADA_MAX_DEG','Entrada máxima (°)',30,120,1,'sube esto = flexión total'],['CODO_ZONA_MUERTA_DEG','Zona muerta (°)',0,5,.5,''],['CODO_VEL_MAX_DPS','Velocidad máxima (°/s)',30,300,10,'evita tirones y picos de corriente'],['CODO_SENTIDO','Sentido',-1,1,2,'−1 si flexiona al revés']]],
 ['Mano (EMG)',[['UMBRAL_ON','Umbral de cierre (%)',5,60,1,'% del rango calibrado'],['UMBRAL_OFF','Umbral de apertura (%)',3,50,1,'histéresis'],['FILTRO_ALPHA','Suavizado de la envolvente',.05,.9,.05,'0–1'],['CERRADO_MIN_MS','Tiempo mínimo cerrada (ms)',0,500,10,'']]],
 ['Modo saludo',[['SALUDO_CODO','Codo (°)',0,135,5,''],['SALUDO_AMP','Amplitud de la muñeca (±°)',5,90,5,'respeta el límite de la muñeca'],['SALUDO_HZ','Frecuencia (Hz)',.3,2.5,.1,'']]]
];
const SERVOS=[
 {id:'dedos',n:'DEDOS',pin:18,model:'SG90',us:[500,2400],min:0,max:100,inv:false},
 {id:'indice',n:'ÍNDICE',pin:19,model:'MG996R',us:[500,2500],min:0,max:70,inv:false},
 {id:'pulgar',n:'PULGAR',pin:23,model:'SG90',us:[500,2400],min:0,max:120,inv:false},
 {id:'codo',n:'CODO',pin:13,model:'MG996R',us:[500,2500],min:0,max:135,inv:false}];
const PATRONES={puno:{n:'Puño',d:1,i:1,p:1},pinza:{n:'Pinza fina',d:0,i:1,p:1},lateral:{n:'Lateral',d:1,i:1,p:0},senalar:{n:'Señalar',d:1,i:0,p:1},abrir:{n:'Abrir',d:0,i:0,p:0}};
const MODOS=[['mioelectrico','Mioeléctrico'],['espejo','Espejo IMU'],['manual','Manual'],['demo','Demo'],['saludo','Saludo']];

const S={modo:'mioelectrico',paro:false,sim:true,patron:'puno',ws:null,lat:0,wsOk:false,mqttBroker:false,
 fail:{brazo:false,emg:false},
 imu:{ref:{roll:0,pitch:0},brazo:{roll:0,pitch:0},err:[0,0]},
 rel:{pitch:0,roll:0},
 emg:{mv:400,pct:0,estado:'reposo',calidad:'Buena'},
 act:{codo:0,muneca:0,pasos:0,objetivo:0,dedos:0,indice:0,pulgar:0},
 man:{codo:0,muneca:0,dedos:0,indice:0,pulgar:0},
 cal:{sensores:false,imu:false,codo:false,emg:false,servos:false},
 mv:{base:400,max:1500},off:{roll:0,pitch:0},hold:false,
 params:Object.assign({},DEF),servos:SERVOS.map(x=>Object.assign({},x)),
 mount:{eje:'X',invCodo:false,invMun:false},subj:'S-001'};

/* ---------- Registro de eventos ---------- */
const EV=[];
function logEv(msg,lvl){
  const d=new Date(),h=d.toTimeString().slice(0,8);
  EV.unshift({h,msg,lvl:lvl||''}); if(EV.length>120)EV.pop();
  const el=$('#log'); if(el) el.innerHTML=EV.slice(0,40).map(e=>`<div class="${e.lvl}"><span class="t">${e.h}</span> ${esc(e.msg)}</div>`).join('');
}

/* ---------- Ventana de confirmación ---------- */
function modal(title,body,btns){
  return new Promise(res=>{
    $('#mTitle').textContent=title; $('#mBody').textContent=body;
    const b=$('#mBtns'); b.innerHTML='';
    btns.forEach(([t,v,cls])=>{const e=document.createElement('button');e.className='btn '+(cls||'');e.textContent=t;e.onclick=()=>{$('#modal').classList.remove('on');res(v)};b.appendChild(e)});
    $('#modal').classList.add('on'); b.lastChild.focus();
  });
}
function saveBlob(name,blob){
  try{const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove()},500);return true}catch(e){return false}
}

/* ---------- MQTT vía servidor Python (sin claves en el navegador) ----------
   Browser -> POST /api/mqtt/command -> Paho -> broker -> ESP32.
   ESP32 -> MQTT telemetria/estado/ack -> GET /api/mqtt/status.
   La publicación al broker NO prueba que se movió un motor.
   ---------------------------------------------------------------------- */
let mqttLastSeq=0,mqttPollBusy=false,mqttLastOnline=false;
function applyMessage(m){
  if(!m||typeof m!=='object')return;
  switch(m.t){
    case 'estado':
      if(m.modo)S.modo=m.modo;
      if('paro' in m)S.paro=!!m.paro;
      if(m.cal)Object.assign(S.cal,m.cal);
      if(m.params)syncDesdeEsp32(m.params);
      break;
    case 'imu':
      if(m.ref)Object.assign(S.imu.ref,m.ref);
      if(m.brazo)Object.assign(S.imu.brazo,m.brazo);
      if(m.rel)Object.assign(S.rel,m.rel);
      if(m.err)S.imu.err=m.err;
      break;
    case 'actuadores':
      S._lastActuadoresAt=Date.now();
      for(const k of ['codo','muneca','pasos','objetivo','dedos','indice','pulgar'])
        if(typeof m[k]==='number'&&Number.isFinite(m[k]))S.act[k]=m[k];
      if(m.patron)S.patron=m.patron;
      break;
    case 'emg_env':
      S.emg.mv=m.mv??S.emg.mv;S.emg.pct=m.pct??S.emg.pct;
      S.emg.estado=m.estado||S.emg.estado;S.emg.calidad=m.calidad||S.emg.calidad;
      break;
    case 'evento':logEv(m.msg,m.nivel==='error'?'e':m.nivel==='aviso'?'w':'');break;
  }
}
/* Refleja los ajustes que la ESP32 tiene guardados (NVS). */
let ultimoAjuste=0;
function syncDesdeEsp32(p){
  if(Date.now()-ultimoAjuste<3000)return;
  let cambio=false;
  for(const k of ['UMBRAL_ON','UMBRAL_OFF','CERRADO_MIN_MS','SALUDO_CODO','SALUDO_AMP','SALUDO_HZ'])
    if(typeof p[k]==='number'&&Number.isFinite(p[k])&&S.params[k]!==p[k]){S.params[k]=p[k];cambio=true}
  if(cambio){setThr();if($('#params').children.length)syncParams()}
}
async function send(cmd){
  if(S.sim){logEv('Simulación · '+cmd.cmd,'t');return {simulated:true};}
  if(!S.wsOk&&cmd.cmd!=='paro'){
    logEv('Orden no enviada: ESP32 desconectada ('+cmd.cmd+')','w');
    return {error:'ESP32 desconectada'};
  }
  try{
    const res=await fetch('/api/mqtt/command',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(cmd)
    });
    const data=await res.json();
    if(!res.ok)throw new Error(data.error||'HTTP '+res.status);
    logEv('MQTT publicado · '+cmd.cmd+' · esperando confirmación ESP32','t');
    return data;
  }catch(e){
    logEv('Error MQTT: '+e.message,'e');
    const info=$('#wsInfo');if(info)info.textContent='No se envió la orden: '+e.message;
    return {error:e.message};
  }
}
async function mqttPoll(){
  if(mqttPollBusy)return;
  mqttPollBusy=true;
  try{
    const r=await fetch('/api/mqtt/status?since='+mqttLastSeq,{cache:'no-store'});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const st=await r.json();
    S.mqttBroker=!!st.broker_connected;
    S.wsOk=!!st.esp_online&&S.mqttBroker;
    S.mqttReady=!!st.actuators_ready;
    const connected=S.wsOk;
    const msg=connected?'MQTT conectado a ESP32 ('+st.broker_host+':'+st.broker_port+')'+(S.mqttReady?' · actuadores habilitados':' · solo diagnóstico, sin actuadores'):
      st.broker_connected?'Broker conectado; ESP32 no responde':
      'Sin broker MQTT'+(st.error?' · '+st.error:'');
    const info=$('#wsInfo');if(info)info.textContent=msg;
    const link=$('#mqttStatus');if(link)link.textContent=msg;
    if(connected!==mqttLastOnline){
      logEv(connected?'ESP32 detectada por MQTT':'Se perdió el enlace MQTT con ESP32',connected?'':'w');
      mqttLastOnline=connected;
    }
    if(!S.sim){
      if(st.last_status&&st.last_status.t==='estado')applyMessage(st.last_status);
      for(const ev of (st.events||[])){
        if(ev.seq>mqttLastSeq){mqttLastSeq=ev.seq;applyMessage(ev.data);}
      }
    } else if(st.seq>mqttLastSeq){mqttLastSeq=st.seq;}
    if(st.last_ack&&st.last_ack.id&&st.last_ack.id!==S._lastAckId){
      S._lastAckId=st.last_ack.id;
      logEv('ESP32 confirmó '+(st.last_ack.cmd||'orden')+': '+(st.last_ack.message||st.last_ack.result||'recibida'),st.last_ack.ok?'':'w');
    }
  }catch(e){
    S.wsOk=false;
    const info=$('#wsInfo');if(info)info.textContent='No se pudo consultar el servidor local: '+e.message;
  }finally{mqttPollBusy=false;}
}
async function mqttConnect(){
  await mqttPoll();
  if(!S.wsOk||!S.mqttReady){
    logEv('El control real exige ESP32 conectada y firmware con actuadores habilitados','w');return;
  }
  S.sim=false;$('#simOn').checked=false;
  S._lastActuadoresAt=0; // solo aceptará movimientos tras recibir telemetría REAL reciente
  mqttLastSeq=Math.max(0,mqttLastSeq-2); // próxima consulta relee las últimas muestras
  logEv('Control real activado. Comprueba paro físico y espacio libre.','w');
}
setInterval(mqttPoll,1000);
setTimeout(mqttPoll,150);

/* ---------- Grabación ---------- */
const REC={on:false,t0:0,acc:0,frames:[],sessions:[]};

/* ---------- Simulación (datos sintéticos) ---------- */
const SIM={t:0,emgF:0,nextB:2.5,burst:null,closed:false,tClose:-9,tOpen:-9,codo:0,mun:0,ded:0,ind:0,pul:0,wrLast:0,wrT:0};
function simEmgTarget(){
  const t=SIM.t;
  if(!SIM.burst&&t>=SIM.nextB)SIM.burst={s:t,d:2.2+Math.random()*1.6,a:42+Math.random()*50};
  let v=0;
  if(SIM.burst){const x=t-SIM.burst.s,b=SIM.burst;
    if(x>=b.d){SIM.nextB=t+2.5+Math.random()*3;SIM.burst=null}
    else v=b.a*clamp(x/.25,0,1)*clamp((b.d-x)/.3,0,1)}
  return v+Math.random()*2.2;
}
function simStep(dt){
  SIM.t+=dt; const P=S.params;
  if(S.sim){
    let pitch,roll;
    if(S.hold){pitch=0;roll=0}else{pitch=clamp(46+54*Math.sin(SIM.t*.30-1.4),0,100);roll=60*Math.sin(SIM.t*.52)}
    const n=()=>Math.random()-.5;
    S.imu.ref.roll=n()*.3;S.imu.ref.pitch=n()*.3;
    if(S.fail.brazo){S.imu.err[1]+=1}else{S.imu.brazo.roll=roll+n()*.4;S.imu.brazo.pitch=pitch+n()*.4}
    S.rel.pitch=S.imu.brazo.pitch-S.imu.ref.pitch-S.off.pitch;
    S.rel.roll=S.imu.brazo.roll-S.imu.ref.roll-S.off.roll;
    // EMG (envolvente ya filtrada, % del rango calibrado)
    const a=1-Math.pow(1-P.FILTRO_ALPHA,dt/.01);
    SIM.emgF+=a*((S.fail.emg?0:simEmgTarget())-SIM.emgF);
    S.emg.pct=clamp(SIM.emgF,0,100);
    S.emg.mv=S.fail.emg?0:Math.round(S.mv.base+S.emg.pct/100*(S.mv.max-S.mv.base)+(Math.random()-.5)*6);
    S.emg.calidad=S.fail.emg?'Electrodo desconectado':(S.emg.mv>3200?'Saturación':'Buena');
    const now=SIM.t;
    if(!SIM.closed&&S.emg.pct>=P.UMBRAL_ON){SIM.closed=true;SIM.tClose=now;logEv('Fuerza detectada: mano CERRADA')}
    else if(SIM.closed&&S.emg.pct<P.UMBRAL_OFF&&(now-SIM.tClose)*1000>=P.CERRADO_MIN_MS){SIM.closed=false;SIM.tOpen=now;logEv('Fuerza liberada: mano ABIERTA')}
    S.emg.estado=SIM.closed?'cierre':(now-SIM.tOpen<.4?'apertura':'reposo');
    // objetivos según el modo
    const inc=S.rel.pitch*P.CODO_SENTIDO*(S.mount.invCodo?-1:1);
    const frac=clamp((inc-P.CODO_INICIO_DEG)/(P.CODO_ENTRADA_MAX_DEG-P.CODO_INICIO_DEG),0,1);
    let codoT=P.CODO_ANG_EXTENDIDO+frac*(P.CODO_ANG_FLEXIONADO-P.CODO_ANG_EXTENDIDO);
    let wr=clamp(S.rel.roll*P.ESCALA_BASE*P.SENTIDO*(S.mount.invMun?-1:1),-P.LIMITE_BASE_DEG,P.LIMITE_BASE_DEG);
    if(Math.abs(wr-SIM.wrLast)>P.ZONA_MUERTA_DEG)SIM.wrLast=wr; wr=SIM.wrLast;
    let pat={d:0,i:0,p:0},vel=P.CODO_VEL_MAX_DPS;
    const pt=PATRONES[S.patron]||PATRONES.puno;
    if(!S.paro){
      switch(S.modo){
        case 'mioelectrico': if(SIM.closed)pat=pt; break;
        case 'espejo': break;
        case 'manual': codoT=S.man.codo; wr=S.man.muneca; pat={d:S.man.dedos/100,i:S.man.indice/100,p:S.man.pulgar/100}; break;
        case 'demo': codoT=clamp(90+95*Math.sin(SIM.t*.9),0,135); wr=70*Math.sin(SIM.t*.7); pat=Math.sin(SIM.t*.8)>0?pt:{d:0,i:0,p:0}; vel=220; break;
        case 'saludo': codoT=P.SALUDO_CODO; wr=P.SALUDO_AMP*Math.sin(2*Math.PI*P.SALUDO_HZ*SIM.t); break;
      }
      SIM.wrT=wr;
      SIM.codo+=clamp(codoT-SIM.codo,-vel*dt,vel*dt);
      SIM.mun+=clamp(wr-SIM.mun,-260*dt,260*dt);
      const k=1-Math.exp(-dt/.06),sv=S.servos;
      const tgt=(i,f)=>sv[i].min+clamp(f,0,1)*(sv[i].max-sv[i].min);
      SIM.ded+=(tgt(0,pat.d)-SIM.ded)*k; SIM.ind+=(tgt(1,pat.i)-SIM.ind)*k; SIM.pul+=(tgt(2,pat.p)-SIM.pul)*k;
    }
    Object.assign(S.act,{codo:SIM.codo,muneca:SIM.mun,pasos:Math.round(SIM.mun*2048/360),objetivo:Math.round(SIM.wrT*2048/360),dedos:SIM.ded,indice:SIM.ind,pulgar:SIM.pul});
  }
  // grabación a 20 Hz
  if(REC.on){REC.acc+=dt;if(REC.acc>=.05){REC.acc=0;REC.frames.push(snapshot(SIM.t-REC.t0))}}
}
function snapshot(t){return {t,pct:S.emg.pct,mv:S.emg.mv,bp:S.imu.brazo.pitch,br:S.imu.brazo.roll,rp:S.imu.ref.pitch,rr:S.imu.ref.roll,
  relp:S.rel.pitch,relr:S.rel.roll,codo:S.act.codo,mun:S.act.muneca,pasos:S.act.pasos,ded:S.act.dedos,ind:S.act.indice,pul:S.act.pulgar,est:S.emg.estado}}
function framesCsv(fr){
  const h='t_s,envolvente_pct,emg_mV,brazo_pitch,brazo_roll,hombro_pitch,hombro_roll,rel_pitch,rel_roll,codo_deg,muneca_deg,pasos,dedos_deg,indice_deg,pulgar_deg,estado';
  return h+'\n'+fr.map(f=>[f.t.toFixed(3),f.pct.toFixed(2),f.mv,f.bp.toFixed(2),f.br.toFixed(2),f.rp.toFixed(2),f.rr.toFixed(2),f.relp.toFixed(2),f.relr.toFixed(2),f.codo.toFixed(1),f.mun.toFixed(1),f.pasos,f.ded.toFixed(1),f.ind.toFixed(1),f.pul.toFixed(1),f.est].join(',')).join('\n');
}

/* ---------- Historial de la envolvente para las gráficas ---------- */
const HIST=[]; let histPaused=false;
function pushHist(){ if(histPaused)return; HIST.push([SIM.t,S.emg.pct,S.emg.mv]); while(HIST.length&&SIM.t-HIST[0][0]>65)HIST.shift(); }
/* =====================================================================
   GRÁFICOS: canvas 2D, gráfica de envolvente, diales y gemelo digital
   ===================================================================== */
const C={cy:'#52d6ec',cy2:'#2a8da0',or:'#f39a2b',ok:'#43e0a0',red:'#ff5a5a',tx:'#d9e8ef',mut:'#7f9aa8',line:'#1d3846',bg:'#060d12'};
function fit(cv,h){
  if(h&&!cv.dataset.h){cv.style.height=h+'px';cv.dataset.h=1}
  const r=cv.getBoundingClientRect(),d=Math.min(window.devicePixelRatio||1,2);
  const w=Math.max(10,Math.round(r.width)),hh=Math.max(10,Math.round(r.height));
  if(cv.width!==w*d||cv.height!==hh*d){cv.width=w*d;cv.height=hh*d}
  const g=cv.getContext('2d');g.setTransform(d,0,0,d,0,0);return {g,w,h:hh};
}
const FONT_M='11px "IBM Plex Mono",monospace';

/* ---------- Gráfica de la envolvente ---------- */
function drawEmg(cv,data,opt){
  const {g,w,h}=fit(cv,opt.h||190), P=S.params;
  g.clearRect(0,0,w,h);
  const L=34,R=8,T=8,B=18,pw=w-L-R,ph=h-T-B;
  const tN=data.length?data[data.length-1][0]:0,win=opt.win,t0=tN-win;
  let ymax=100;
  if(opt.auto){let m=10;for(const p of data)if(p[0]>=t0&&p[1]>m)m=p[1];ymax=Math.min(100,Math.ceil(m*1.25/10)*10)}
  const X=t=>L+(t-t0)/win*pw,Y=v=>T+ph-clamp(v/ymax,0,1)*ph;
  g.strokeStyle=C.line;g.lineWidth=1;g.fillStyle=C.mut;g.font=FONT_M;g.textAlign='right';
  const step=ymax<=40?10:ymax<=60?20:25;
  for(let v=0;v<=ymax;v+=step){const y=Math.round(Y(v))+.5;g.beginPath();g.moveTo(L,y);g.lineTo(L+pw,y);g.stroke();g.fillText(v,L-5,y+4)}
  g.textAlign='center';
  for(let s=0;s<=win;s+=win<=10?2:win<=30?5:10){const x=Math.round(X(t0+s))+.5;g.beginPath();g.moveTo(x,T);g.lineTo(x,T+ph);g.stroke();g.fillText(opt.abs?f0(t0+s)+'s':'-'+f0(win-s)+'s',x,h-4)}
  if(opt.thr){
    const ln=(v,c,txt)=>{g.strokeStyle=c;g.setLineDash([6,4]);g.beginPath();g.moveTo(L,Y(v));g.lineTo(L+pw,Y(v));g.stroke();g.setLineDash([]);g.fillStyle=c;g.textAlign='left';g.fillText(txt,L+4,Y(v)-4)};
    ln(P.UMBRAL_ON,C.or,'ON '+P.UMBRAL_ON+'%');ln(P.UMBRAL_OFF,C.mut,'OFF '+P.UMBRAL_OFF+'%');
  }
  if(opt.band){g.fillStyle='rgba(67,224,160,.14)';g.fillRect(L,Y(opt.band[1]),pw,Y(opt.band[0])-Y(opt.band[1]))}
  g.beginPath();let first=true;
  for(const p of data){if(p[0]<t0)continue;const x=X(p[0]),y=Y(p[1]);first?(g.moveTo(x,y),first=false):g.lineTo(x,y)}
  g.lineWidth=1.8;g.strokeStyle=C.cy;g.stroke();
  if(data.length){g.lineTo(X(tN),T+ph);g.lineTo(X(Math.max(t0,data[0][0])),T+ph);g.closePath();g.fillStyle='rgba(82,214,236,.10)';g.fill()}
  if(opt.cursor!=null){const x=X(opt.cursor);g.strokeStyle=C.or;g.lineWidth=1.2;g.beginPath();g.moveTo(x,T);g.lineTo(x,T+ph);g.stroke()}
}

/* ---------- Diales ---------- */
function dial(cv,val,min,max,opt){
  const {g,w,h}=fit(cv,opt.h);g.clearRect(0,0,w,h);
  const cx=w/2,cy=h*.72,r=Math.min(w/2-14,h*.66);
  const a0=Math.PI*1.1,a1=Math.PI*1.9;
  const ang=v=>a0+(clamp(v,min,max)-min)/(max-min)*(a1-a0);
  g.lineWidth=8;g.lineCap='butt';g.strokeStyle='#14303c';g.beginPath();g.arc(cx,cy,r,a0,a1);g.stroke();
  if(opt.zero!==undefined){g.strokeStyle=C.cy2;g.beginPath();const z=ang(opt.zero),v=ang(val);g.arc(cx,cy,r,Math.min(z,v),Math.max(z,v));g.stroke()}
  else{g.strokeStyle=C.cy;g.beginPath();g.arc(cx,cy,r,a0,ang(val));g.stroke()}
  g.lineWidth=1;g.strokeStyle=C.line;
  for(let i=0;i<=10;i++){const a=a0+i/10*(a1-a0),r1=r+8,r2=r+(i%5?12:16);g.beginPath();g.moveTo(cx+Math.cos(a)*r1,cy+Math.sin(a)*r1);g.lineTo(cx+Math.cos(a)*r2,cy+Math.sin(a)*r2);g.stroke()}
  const a=ang(val);g.strokeStyle=C.or;g.lineWidth=2.4;g.beginPath();g.moveTo(cx,cy);g.lineTo(cx+Math.cos(a)*(r-12),cy+Math.sin(a)*(r-12));g.stroke();
  g.fillStyle=C.or;g.beginPath();g.arc(cx,cy,4,0,7);g.fill();
  g.fillStyle=C.tx;g.textAlign='center';g.font='600 22px "Barlow Condensed",sans-serif';g.fillText(Math.round(val)+'°',cx,cy-r*.32);
  g.font='600 11.5px "Barlow Condensed",sans-serif';g.fillStyle=C.mut;g.fillText(opt.label,cx,cy+18);
  g.font='10.5px "IBM Plex Mono",monospace';g.textAlign='left';g.fillText(min,cx-r-6,cy+14);g.textAlign='right';g.fillText(max,cx+r+6,cy+14);
}
function ring(cv,pct,state){
  const {g,w,h}=fit(cv,150);g.clearRect(0,0,w,h);
  const cx=w/2,cy=h/2,r=Math.min(w,h)/2-14,P=S.params;
  g.lineWidth=10;g.strokeStyle='#14303c';g.beginPath();g.arc(cx,cy,r,0,7);g.stroke();
  const a=-Math.PI/2,col=state==='cierre'?C.or:C.cy;
  g.strokeStyle=col;g.beginPath();g.arc(cx,cy,r,a,a+clamp(pct,0,100)/100*Math.PI*2);g.stroke();
  g.lineWidth=2;for(const[v,c]of[[P.UMBRAL_ON,C.or],[P.UMBRAL_OFF,C.mut]]){const an=a+v/100*Math.PI*2;g.strokeStyle=c;g.beginPath();g.moveTo(cx+Math.cos(an)*(r-9),cy+Math.sin(an)*(r-9));g.lineTo(cx+Math.cos(an)*(r+9),cy+Math.sin(an)*(r+9));g.stroke()}
  g.fillStyle=C.tx;g.textAlign='center';g.font='600 34px "Barlow Condensed",sans-serif';g.fillText(pct.toFixed(0)+'%',cx,cy+6);
  g.font='600 12px "Barlow Condensed",sans-serif';g.fillStyle=col;g.fillText((state||'reposo').toUpperCase(),cx,cy+26);
}

/* ---------- Motor 3D mínimo (painter's algorithm) ---------- */
const V={add:(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]],sub:(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],mul:(a,k)=>[a[0]*k,a[1]*k,a[2]*k],
 dot:(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2],cross:(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],
 len:a=>Math.hypot(a[0],a[1],a[2]),norm:a=>{const l=V.len(a)||1;return[a[0]/l,a[1]/l,a[2]/l]}};
const rad=d=>d*Math.PI/180;

class Scene3D{
  constructor(cv,opt){this.cv=cv;this.h=opt&&opt.h||360;this.yaw=-.9;this.pitch=.32;this.zoom=1;this.subj=true;this.axes=true;this.items=[];this.dragging=false;
    cv.style.touchAction='none';cv.style.cursor='grab';
    cv.addEventListener('pointerdown',e=>{this.dragging=true;this.lx=e.clientX;this.ly=e.clientY;cv.setPointerCapture(e.pointerId);cv.style.cursor='grabbing'});
    cv.addEventListener('pointermove',e=>{if(!this.dragging)return;this.yaw+=(e.clientX-this.lx)*.008;this.pitch=clamp(this.pitch+(e.clientY-this.ly)*.006,-.2,1.2);this.lx=e.clientX;this.ly=e.clientY});
    const up=()=>{this.dragging=false;cv.style.cursor='grab'};cv.addEventListener('pointerup',up);cv.addEventListener('pointercancel',up);
    cv.addEventListener('wheel',e=>{e.preventDefault();this.zoom=clamp(this.zoom*(e.deltaY<0?1.08:.92),.6,2.2)},{passive:false});}
  view(n){const m={front:[0,.12],tres:[-.9,.3],lat:[-1.5708,.1]}[n];if(m){this.yaw=m[0];this.pitch=m[1]}}
  /* rotación de cámara: yaw alrededor de Z (arriba), pitch alrededor del eje horizontal */
  proj(p){
    const cy=Math.cos(this.yaw),sy=Math.sin(this.yaw),cp=Math.cos(this.pitch),sp=Math.sin(this.pitch);
    const x1=p[0]*cy-p[1]*sy,y1=p[0]*sy+p[1]*cy,z1=p[2]+16;
    const y2=y1*cp-z1*sp,z2=y1*sp+z1*cp;
    const s=this.sc*this.zoom;
    return [this.w/2+x1*s,this.h2*.5-z2*s,y2];
  }
  /* primitivas: se acumulan con su profundidad y se pintan de atrás hacia adelante */
  line(a,b,col,wd,dash){this.items.push({k:'l',a,b,col,wd,dash,d:(this.proj(a)[2]+this.proj(b)[2])/2})}
  poly(pts,fill,stroke,wd){const pp=pts.map(p=>this.proj(p));this.items.push({k:'p',pp,fill,stroke,wd,d:pp.reduce((s,q)=>s+q[2],0)/pp.length})}
  circ(c,r,fill,stroke){const q=this.proj(c);this.items.push({k:'c',q,r:r*this.sc*this.zoom,fill,stroke,d:q[2]})}
  text(p,t,col){const q=this.proj(p);this.items.push({k:'t',q,t,col,d:q[2]-999})}
  /* caja orientada: centro, ejes (u,v,w unitarios) y semiextensiones */
  box(c,u,v,w,hu,hv,hw,fill,stroke){
    const P=[];for(const a of[-1,1])for(const b of[-1,1])for(const d of[-1,1])P.push(V.add(c,V.add(V.add(V.mul(u,a*hu),V.mul(v,b*hv)),V.mul(w,d*hw))));
    const F=[[0,1,3,2],[4,5,7,6],[0,1,5,4],[2,3,7,6],[0,2,6,4],[1,3,7,5]];
    for(const f of F)this.poly(f.map(i=>P[i]),fill,stroke,1);
  }
  /* segmento cilíndrico aproximado por caja alargada de sección cuadrada */
  seg(a,b,r,fill,stroke){
    const d=V.sub(b,a),L=V.len(d);if(L<1e-6)return;const u=V.norm(d);
    let t=Math.abs(u[2])>.9?[1,0,0]:[0,0,1];const v=V.norm(V.cross(u,t)),w=V.cross(u,v);
    this.box(V.mul(V.add(a,b),.5),u,v,w,L/2,r,r,fill,stroke);
  }
  render(){
    const {g,w,h}=fit(this.cv,this.h);this.w=w;this.h2=h;this.sc=Math.min(w/165,h/118);this.items=[];
    g.clearRect(0,0,w,h);
    this.floor();this.build();
    this.items.sort((a,b)=>b.d-a.d);
    for(const it of this.items){
      if(it.k==='l'){g.strokeStyle=it.col;g.lineWidth=it.wd||1;g.setLineDash(it.dash||[]);g.beginPath();const a=this.proj(it.a),b=this.proj(it.b);g.moveTo(a[0],a[1]);g.lineTo(b[0],b[1]);g.stroke();g.setLineDash([])}
      else if(it.k==='p'){g.beginPath();it.pp.forEach((q,i)=>i?g.lineTo(q[0],q[1]):g.moveTo(q[0],q[1]));g.closePath();if(it.fill){g.fillStyle=it.fill;g.fill()}if(it.stroke){g.strokeStyle=it.stroke;g.lineWidth=it.wd||1;g.stroke()}}
      else if(it.k==='c'){g.beginPath();g.arc(it.q[0],it.q[1],Math.max(2,it.r),0,7);if(it.fill){g.fillStyle=it.fill;g.fill()}if(it.stroke){g.strokeStyle=it.stroke;g.lineWidth=1.4;g.stroke()}}
      else{g.fillStyle=it.col;g.font='600 11px "Barlow Condensed",sans-serif';g.textAlign='center';g.fillText(it.t,it.q[0],it.q[1])}
    }
  }
  floor(){
    const z=-62;for(let i=-80;i<=80;i+=20){this.line([i,-60,z],[i,60,z],'rgba(82,214,236,.13)',1);this.line([-80,i*.75,z],[80,i*.75,z],'rgba(82,214,236,.13)',1)}
  }
  /* Cadena de un brazo: hombro → codo (flexión c) → muñeca (giro m) → mano.
     o: origen del hombro; col: colores; pose: {pitch (elevación del brazo), codo, mun, dedos, indice, pulgar} */
  arm(o,pal,pose,opts){
    const up=rad(pose.pitch||0);
    /* brazo superior: cuelga hacia abajo (-z) y se eleva hacia delante (+y) con el pitch */
    const ua=[0,Math.sin(up)*1,-Math.cos(up)];
    const Lu=34,Lf=30;
    const sh=o,el=V.add(sh,V.mul(ua,Lu));
    const c=rad(pose.codo||0);
    /* antebrazo: gira alrededor del eje x (lateral); flexión lleva el antebrazo hacia delante/arriba */
    const side=[1,0,0],fl=V.norm(V.cross(side,ua)); /* dirección de flexión */
    const fa=V.norm(V.add(V.mul(ua,Math.cos(c)),V.mul(fl,Math.sin(c))));
    const wr=V.add(el,V.mul(fa,opts&&opts.noFore?0:Lf));
    pal.upper&&this.seg(sh,el,5.2,pal.fill,pal.stroke);
    this.circ(sh,4.2,pal.joint,pal.stroke);this.circ(el,4,pal.joint,pal.stroke);
    if(opts&&opts.noFore){ /* antebrazo ausente: línea punteada hasta donde estaría */
      const ghost=V.add(el,V.mul(fa,Lf));this.line(el,ghost,pal.stroke,1.2,[4,4]);return;}
    this.seg(el,wr,4.4,pal.fill,pal.stroke);
    /* muñeca: giro alrededor del eje del antebrazo */
    const m=rad(pose.mun||0),b0=V.norm(V.cross(fa,[0,0,1])),n0=V.cross(b0,fa);
    const rr=V.add(V.mul(b0,Math.cos(m)),V.mul(n0,Math.sin(m))),nn=V.sub(V.mul(n0,Math.cos(m)),V.mul(b0,Math.sin(m)));
    this.circ(wr,3.2,pal.joint,pal.stroke);
    if(opts&&opts.thread){ /* servo del codo en el brazo superior y el hilo que sube hasta la muñeca */
      const sv=V.add(sh,V.mul(ua,Lu*.55)),off=V.mul(fl,-7);
      this.box(V.add(sv,off),ua,side,fl,4.5,5.5,3,'rgba(243,154,43,.35)',C.or);
      this.line(V.add(sv,off),wr,C.or,1.8,[3,3]);
      this.text(V.add(V.mul(V.add(sv,wr),.5),V.mul(fl,-9)),'HILO → MUÑECA',C.or);}
    const palmC=V.add(wr,V.mul(fa,6));
    this.box(palmC,fa,rr,nn,6,7,2,pal.fill,pal.stroke);
    /* dedos: cadenas de 2 segmentos que se curvan hacia la normal de la palma */
    const finger=(base,len,curl)=>{
      const k=rad(curl*85);
      const d1=V.norm(V.add(V.mul(fa,Math.cos(k*.8)),V.mul(nn,-Math.sin(k*.8))));
      const p1=V.add(base,V.mul(d1,len*.55));
      const d2=V.norm(V.add(V.mul(fa,Math.cos(k*1.7)),V.mul(nn,-Math.sin(k*1.7))));
      const p2=V.add(p1,V.mul(d2,len*.5));
      this.seg(base,p1,1.5,pal.fill,pal.stroke);this.seg(p1,p2,1.3,pal.fill,pal.stroke);this.circ(p1,1.1,pal.joint,null);
    };
    const fb=V.add(palmC,V.mul(fa,6)),gd=pose.dedos/100,gi=pose.indice/70,gp=pose.pulgar/120;
    finger(V.add(fb,V.mul(rr,-4)),11,gd);finger(V.add(fb,V.mul(rr,-1.4)),11.5,gd);finger(V.add(fb,V.mul(rr,4)),10,gi);
    finger(V.add(V.add(palmC,V.mul(rr,-7)),V.mul(fa,-1)),9,gp*.9);
    if(opts&&opts.axes){const ax=(p,d,c,t)=>{this.line(p,V.add(p,V.mul(d,14)),c,1.6);this.text(V.add(p,V.mul(d,17)),t,c)};
      ax(palmC,fa,'#ff8b8b','X');ax(palmC,rr,'#6fe3a8','Y');ax(palmC,nn,'#7fb0ff','Z')}
  }
  build(){
    const A=S.act,R=S.rel;
    const showS=this.subj,showAx=this.axes;
    if(showS)this.arm([-34,0,30],{fill:'rgba(230,240,245,.10)',stroke:'#cfe0e8',joint:'#e8f4f8',upper:true},
      {pitch:S.imu.brazo.pitch,codo:0,mun:S.imu.brazo.roll,dedos:0,indice:0,pulgar:0},{noFore:true,axes:showAx});
    this.arm([34,0,30],{fill:'rgba(82,214,236,.16)',stroke:C.cy,joint:C.or,upper:true},
      {pitch:Math.max(0,S.rel.pitch*0.0),codo:A.codo,mun:A.muneca,dedos:A.dedos,indice:A.indice,pulgar:A.pulgar},{axes:showAx,thread:true});
    this.text([-34,0,-42],'SUJETO','#cfe0e8');this.text([34,0,-42],'ROBOT',C.cy);
  }
}
/* =====================================================================
   PANTALLAS: navegación, panel, calibración, entrenamiento, sesiones, voz, ajustes
   ===================================================================== */
const ICON={
 panel:'<svg viewBox="0 0 24 24"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>',
 calibrar:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg>',
 entrenamiento:'<svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/></svg>',
 sesiones:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16"/><path d="M3 9h18M8 4v5"/></svg>',
 voz:'<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
 ajustes:'<svg viewBox="0 0 24 24"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>'};
const SCREENS=[['panel','Panel'],['calibrar','Calibrar'],['entrenamiento','Entrenamiento'],['sesiones','Sesiones'],['voz','Guía por voz'],['ajustes','Ajustes']];
let cur='panel';
function go(n){ if(!SCREENS.find(s=>s[0]===n))n='panel'; cur=n;
  $$('.screen').forEach(s=>s.classList.toggle('on',s.id==='s-'+n));
  $$('#nav a').forEach(a=>a.classList.toggle('on',a.dataset.n===n));
  try{if(location.hash!=='#'+n)history.replaceState(null,'','#'+n)}catch(e){}
  if(n!=='entrenamiento')TR.on=false;
  if(n==='entrenamiento')trStart();
  if(n==='ajustes')buildParams();
  window.scrollTo(0,0);
}
$('#nav').innerHTML=SCREENS.map(([k,t])=>`<a href="#${k}" data-n="${k}" aria-label="${t}">${ICON[k]}<span>${t}</span></a>`).join('');
$('#nav').addEventListener('click',e=>{const a=e.target.closest('a');if(a){e.preventDefault();go(a.dataset.n)}});
document.addEventListener('click',e=>{const b=e.target.closest('[data-go]');if(b)go(b.dataset.go)});
window.addEventListener('hashchange',()=>go(location.hash.slice(1)));

/* ---------- Barra de estado, modos y PARO ---------- */
$('#modes').innerHTML=MODOS.map(([k,t])=>`<button data-m="${k}">${t}</button>`).join('');
$('#modes').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(!S.sim&&b.dataset.m==='demo'){logEv('Demo disponible solo en simulación; no existe en firmware físico','w');return;}S.modo=b.dataset.m;send({cmd:'modo',val:S.modo});logEv('Modo: '+b.textContent)});
function setParo(on){S.paro=on;send({cmd:on?'paro':'reanudar'});logEv(on?'PARO de software activado':'Reanudado',on?'e':'')}
$('#paro').addEventListener('click',()=>{if(!S.paro)setParo(true);else $('#reanudar').click()});
$('#reanudar').addEventListener('click',async()=>{
  const v=await modal('Reanudar el brazo','Verifica que el brazo y el sujeto estén en una posición segura antes de continuar.',[['Cancelar',0],['Reanudar',1,'pri']]);
  if(v)setParo(false)});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('#modal').classList.contains('on')&&!S.paro)setParo(true)});
$('#neutra').addEventListener('click',()=>{S.off.roll=S.imu.brazo.roll-S.imu.ref.roll;S.off.pitch=S.imu.brazo.pitch-S.imu.ref.pitch;logEv('Pose neutra rápida aplicada')});

function sensorState(){const b=S.fail.brazo?0:1,e=S.fail.emg?0:1;return {ref:1,brazo:b,emg:e}}
function renderStatus(){
  const ss=sensorState(),all=ss.ref&&ss.brazo&&ss.emg;
  const chip=(cls,t,v)=>`<span class="chip ${cls}"><i></i>${t}: <b>${v}</b></span>`;
  $('#chips').innerHTML=
   chip(S.paro?'bad':'',  'Brazo',S.paro?'PARO':'Activo')+
   chip(S.sim?'warn':(S.wsOk?'':'bad'),'Enlace',S.sim?'Simulación':(S.wsOk?'Conectado'+(S.lat?' · '+S.lat+' ms':''):'Sin conexión'))+
   chip(all?'':'warn','Sensores',all?'3 de 3':(ss.ref+ss.brazo+ss.emg)+' de 3')+
   chip(S.cal.imu&&S.cal.emg&&S.cal.codo?'':'warn','Calibración',S.cal.imu&&S.cal.emg&&S.cal.codo?'Completa':'Pendiente')+
   chip(S.emg.estado==='cierre'?'warn':'off','Mano',S.emg.estado.toUpperCase());
  $$('#modes button').forEach(b=>b.classList.toggle('on',b.dataset.m===S.modo));
  $('#paro').classList.toggle('on',S.paro);$('#paro').textContent=S.paro?'PARO ACTIVO':'PARO';
  $('#alerta').hidden=!S.paro;
  $('#manual').hidden=S.modo!=='manual';
  const rs=(id,t,v,c)=>{$(id).innerHTML=`<div class="l"><span>${t}</span><b class="${c||''}">${v}</b></div>`};
  rs('#roSens','Sensores',all?'3 de 3 en línea':'Revisar: '+(!ss.brazo?'IMU brazo ':'')+(!ss.emg?'EMG':''),all?'':'w');
  rs('#roLink','Enlace',S.sim?'simulado':(S.wsOk?'MQTT':'sin conexión'));
  rs('#roSes','Sesión',REC.on?'grabando '+(SIM.t-REC.t0).toFixed(0)+' s':'sin grabar');
  $('#recDot').style.display=REC.on?'inline-block':'none';$('#recDot').className=REC.on?'rec':'';
}

/* ---------- PANEL ---------- */
const scene=new Scene3D($('#cvTwin'),{h:440});
$('#views').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;$$('#views button').forEach(x=>x.classList.toggle('on',x===b));scene.view(b.dataset.v)});
$('#showSubj').onchange=e=>scene.subj=e.target.checked;
$('#showAxes').onchange=e=>scene.axes=e.target.checked;
let emgWin=10,emgAuto=false;
$('#emgWin').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;emgWin=+b.dataset.w;$$('#emgWin button').forEach(x=>x.classList.toggle('on',x===b))});
$('#emgPause').onclick=()=>{histPaused=!histPaused;$('#emgPause').textContent=histPaused?'Continuar':'Pausar'};
$('#emgAuto').onchange=e=>emgAuto=e.target.checked;
function setThr(){$('#thrOn').value=S.params.UMBRAL_ON;$('#thrOff').value=S.params.UMBRAL_OFF;$('#thrOnV').textContent=S.params.UMBRAL_ON+' %';$('#thrOffV').textContent=S.params.UMBRAL_OFF+' %'}
function onThr(k,el){let v=+el.value;if(k==='UMBRAL_ON')v=Math.max(v,S.params.UMBRAL_OFF+5);else v=Math.min(v,S.params.UMBRAL_ON-5);setParam(k,v)}
$('#thrOn').oninput=e=>onThr('UMBRAL_ON',e.target);$('#thrOff').oninput=e=>onThr('UMBRAL_OFF',e.target);
function setParam(k,v){ultimoAjuste=Date.now();S.params[k]=v;send({cmd:'parametro',val:{k,v}});setThr();if($('#params').children.length)syncParams()}

$('#patrones').innerHTML=Object.entries(PATRONES).map(([k,p])=>`<button data-p="${k}">${p.n}</button>`).join('');
$('#patrones').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;S.patron=b.dataset.p;send({cmd:'patron',val:S.patron})});
$('#bars').innerHTML=SERVOS.map(s=>`<div class="abar"><span class="n">${s.n}<small>GPIO ${s.pin}</small></span><div class="track"><div class="fill" id="bf-${s.id}"></div></div><b id="bv-${s.id}">0°</b></div>`).join('')+
 `<div class="abar"><span class="n">MUÑECA<small>paso a paso</small></span><div class="track"><div class="fill" id="bf-mun" style="left:50%;width:0"></div></div><b id="bv-mun">0°</b></div>`;
$('#manualSliders').innerHTML=[['codo','Codo',0,135],['muneca','Muñeca',-90,90],['dedos','Dedos',0,100],['indice','Índice',0,70],['pulgar','Pulgar',0,120]].map(([k,t,a,b])=>
 `<div class="abar"><span class="n">${t}</span><input type="range" min="${a}" max="${b}" value="${S.man[k]}" data-k="${k}" aria-label="${t}"><b id="mv-${k}">${S.man[k]}°</b></div>`).join('');
$('#manualSliders').addEventListener('input',e=>{const k=e.target.dataset.k;if(!k)return;S.man[k]=+e.target.value;$('#mv-'+k).textContent=e.target.value+'°';send({cmd:'servo_manual',val:{k,v:+e.target.value}})});

let lastPanel=0;
function renderPanel(){
  const A=S.act,E=S.emg,P=S.params;
  ring($('#cvRing'),E.pct,E.estado);
  drawEmg($('#cvEmg'),HIST,{win:emgWin,auto:emgAuto,thr:true,h:190});
  $('#emgState').textContent=E.estado.toUpperCase();$('#emgState').classList.toggle('on',E.estado==='cierre');
  $('#nEmg').textContent=E.pct.toFixed(1)+'%';$('#nMv').textContent=f0(E.mv)+' mV';$('#nBase').textContent=f0(S.mv.base)+' mV';$('#nMax').textContent=f0(S.mv.max)+' mV';
  $('#emgAlert').textContent='Calidad de señal: '+E.calidad;$('#emgAlert').style.color=E.calidad==='Buena'?'':'var(--red)';
  $$('#patrones button').forEach(b=>b.classList.toggle('on',b.dataset.p===S.patron));
  $('#aPitch').textContent=f0(S.imu.brazo.pitch)+'°';$('#aRoll').textContent='roll '+f0(S.imu.brazo.roll)+'°';
  $('#aCodo').textContent=f0(A.codo)+'°';$('#aCodoS').textContent='rango 0–'+f0(P.CODO_ANG_FLEXIONADO)+'°';
  $('#aMun').textContent=f0(A.muneca)+'°';$('#aPasos').textContent='pasos '+A.pasos+' / '+A.objetivo;
  dial($('#cvDialCodo'),A.codo,0,135,{label:'CODO',h:150});
  dial($('#cvDialMun'),A.muneca,-90,90,{label:'MUÑECA',h:150,zero:0});
  for(const s of S.servos){const v=A[s.id];if(v===undefined)continue;const f=$('#bf-'+s.id);f.style.width=clamp((v-s.min)/(s.max-s.min)*100,0,100)+'%';$('#bv-'+s.id).textContent=f0(v)+'°'}
  const m=A.muneca,mf=$('#bf-mun');mf.style.left=(m<0?50+m/90*50:50)+'%';mf.style.width=Math.abs(m)/90*50+'%';$('#bv-mun').textContent=f0(m)+'°';
  scene.render();
}

/* ---------- CALIBRACIÓN ---------- */
const CTABS=[['c-sensores','1 · Sensores'],['c-gyro','2 · Giroscopios'],['c-codo','3 · Codo'],['c-emg','4 · EMG'],['c-servos','5 · Servos']];
$('#calTabs').innerHTML=CTABS.map(([k,t])=>`<button role="tab" data-k="${k}">${t}</button>`).join('');
function calTab(k){$$('.calp').forEach(p=>p.hidden=p.id!==k);$$('#calTabs button').forEach(b=>b.classList.toggle('on',b.dataset.k===k))}
$('#calTabs').addEventListener('click',e=>{const b=e.target.closest('button');if(b)calTab(b.dataset.k)});calTab('c-sensores');

function renderChecks(){
  const ss=sensorState();
  const rows=[['① IMU hombro (referencia)',ss.ref],['② IMU brazo',ss.brazo],['③ Electrodo EMG',ss.emg]];
  $('#chkList').innerHTML=rows.map(([t,ok])=>`<li><span class="dot ${ok?'':'bad'}"></span><span style="flex:1">${t}</span><span class="badge ${ok?'ok':'pend'}">${ok?'RESPONDE':'SIN SEÑAL'}</span></li>`).join('');
  $('#bdy-lines').innerHTML=`<line x1="170" y1="84" x2="164" y2="66" stroke="${ss.ref?C.ok:C.red}"/><line x1="184" y1="133" x2="190" y2="128" stroke="${ss.brazo?C.ok:C.red}"/>`;
}
$('#sensOk').onclick=()=>{S.cal.sensores=true;send({cmd:'calibrar_servo',val:'sensores_ok'});logEv('Sensores confirmados');calTab('c-gyro')};

/* Asistente genérico por fases temporizadas */
function runPhases(phases,onTick,onDone){
  let i=0,t0=performance.now();
  const iv=setInterval(()=>{
    const ph=phases[i],el=(performance.now()-t0)/1000;
    onTick(ph,clamp(el/ph.s,0,1),ph.s-el,i);
    if(el>=ph.s){i++;t0=performance.now();if(i>=phases.length){clearInterval(iv);onDone()}}
  },80);
  return ()=>clearInterval(iv);
}
const nbox=(l,v)=>`<div class="num"><small>${l}</small><b>${v}</b></div>`;
let gyBusy=false;
function gyStart(){ if(gyBusy)return;gyBusy=true;$('#gyGo').hidden=true;$('#gyRep').hidden=true;
  let sum={r:0,p:0,n:0};
  send({cmd:'calibrar_imu'});
  runPhases([{s:4,t:'Quieto, en pose neutra'}],(ph,f,rest)=>{$('#gyInstr').textContent=ph.t+'… '+Math.ceil(rest)+' s';$('#gyProg').style.width=f*100+'%';
    sum.r+=S.imu.brazo.roll-S.imu.ref.roll;sum.p+=S.imu.brazo.pitch-S.imu.ref.pitch;sum.n++},()=>{
    S.off.roll=sum.r/sum.n;S.off.pitch=sum.p/sum.n;S.cal.imu=true;gyBusy=false;
    $('#gyInstr').textContent='Giroscopios calibrados.';$('#gyRep').hidden=false;
    $('#gyRes').innerHTML=`<div class="res">${nbox('Desfase roll',f1(S.off.roll)+'°')}${nbox('Desfase pitch',f1(S.off.pitch)+'°')}${nbox('Muestras',sum.n)}</div><p class="hint" style="margin-top:10px"><span class="badge ok">LISTO</span> La pose neutra es ahora 0°.</p>`;
    logEv('Giroscopios calibrados');});
}
$('#gyGo').onclick=gyStart;$('#gyRep').onclick=gyStart;

/* Codo: capturas de brazo abajo / arriba */
const CO={a:null,b:null};
$('#coA').onclick=()=>{CO.a=S.rel.pitch;$('#coAv').textContent=f0(CO.a)+'°'};
$('#coB').onclick=()=>{CO.b=S.rel.pitch;$('#coBv').textContent=f0(CO.b)+'°'};
$('#coSave').onclick=()=>{
  if(CO.a===null||CO.b===null||CO.b-CO.a<20){$('#coInstr').textContent='Captura primero ambas posiciones (mín. 20° de diferencia).';return}
  setParam('CODO_INICIO_DEG',clamp(Math.round(CO.a),0,30));setParam('CODO_ENTRADA_MAX_DEG',clamp(Math.round(CO.b),30,120));
  S.cal.codo=true;send({cmd:'calibrar_codo',val:{a:CO.a,b:CO.b}});$('#coInstr').textContent='Rango guardado.';logEv('Rango del codo calibrado')};
function drawMap(){
  const cv=$('#cvMap'),{g,w,h}=fit(cv,170),P=S.params,L=36,B=22,T=10,R=10;
  g.clearRect(0,0,w,h);const X=v=>L+v/120*(w-L-R),Y=v=>T+(h-T-B)*(1-v/180);
  g.strokeStyle=C.line;g.fillStyle=C.mut;g.font=FONT_M;g.lineWidth=1;g.textAlign='right';
  for(let v=0;v<=180;v+=45){g.beginPath();g.moveTo(L,Y(v));g.lineTo(w-R,Y(v));g.stroke();g.fillText(v+'°',L-4,Y(v)+4)}
  g.textAlign='center';for(let v=0;v<=120;v+=30)g.fillText(v+'°',X(v),h-6);
  g.strokeStyle=C.cy;g.lineWidth=2;g.beginPath();g.moveTo(X(0),Y(P.CODO_ANG_EXTENDIDO));g.lineTo(X(P.CODO_INICIO_DEG),Y(P.CODO_ANG_EXTENDIDO));g.lineTo(X(P.CODO_ENTRADA_MAX_DEG),Y(P.CODO_ANG_FLEXIONADO));g.lineTo(X(120),Y(P.CODO_ANG_FLEXIONADO));g.stroke();
  const x=X(clamp(S.rel.pitch,0,120)),y=Y(S.act.codo);g.fillStyle=C.or;g.beginPath();g.arc(x,y,5,0,7);g.fill();
  $('#coIni').textContent=P.CODO_INICIO_DEG+'°';$('#coEnt').textContent=P.CODO_ENTRADA_MAX_DEG+'°';$('#coMax').textContent=P.CODO_ANG_FLEXIONADO+'°';
}
/* EMG: reposo 2 s + fuerza 5 s */
let emBusy=false,emSamp=[];
function emStart(){ if(emBusy)return;emBusy=true;$('#emGo').disabled=true;emSamp=[];send({cmd:'calibrar_emg'});
  let rest=[],force=[];
  runPhases([{s:3,t:'Prepárate: no contraigas',k:'w'},{s:2,t:'Relaja el músculo',k:'r'},{s:5,t:'Aprieta con toda tu fuerza',k:'f'}],(ph,f,left)=>{
    $('#emInstr').textContent=ph.t+' · '+Math.ceil(left)+' s';$('#emProg').style.width=f*100+'%';
    if(ph.k==='r')rest.push(S.emg.mv);if(ph.k==='f')force.push(S.emg.mv);emSamp.push(S.emg.pct)},()=>{
    emBusy=false;$('#emGo').disabled=false;
    const base=rest.length?rest.reduce((a,b)=>a+b)/rest.length:0,mx=force.length?Math.max(...force):0,rg=mx-base;
    if(rg<80){S.cal.emg=false;$('#emInstr').textContent='Rango muy pequeño. Repite la calibración.';
      $('#emRes').innerHTML=`<div class="res">${nbox('Rango',f0(rg)+' mV')}</div><p class="hint" style="margin-top:10px"><span class="badge pend">RECHAZADA</span> Mínimo 80 mV. Revisa el electrodo.</p>`;logEv('Calibración EMG rechazada','w');return}
    S.mv.base=base;S.mv.max=mx;S.cal.emg=true;
    $('#emInstr').textContent='Calibración correcta. Relaja el músculo para armar la mano.';
    $('#emRes').innerHTML=`<div class="res">${nbox('Reposo',f0(base)+' mV')}${nbox('Máximo',f0(mx)+' mV')}${nbox('Rango',f0(rg)+' mV')}</div><p class="hint" style="margin-top:10px"><span class="badge ok">LISTO</span> Umbrales: ON ${S.params.UMBRAL_ON} % · OFF ${S.params.UMBRAL_OFF} %.</p>`;
    logEv('EMG calibrado: rango '+f0(rg)+' mV');});
}
$('#emGo').onclick=emStart;
function drawCalEmg(){drawEmg($('#cvCalEmg'),HIST,{win:10,thr:true,h:190})}
/* Servos */
function buildServoCards(){
  $('#servoCards').innerHTML=S.servos.map((s,i)=>`<div class="card scard"><h2>${s.n} <span class="tag">GPIO ${s.pin} · ${s.model}</span></h2>
   <div class="rng"><span>Mínimo</span><input type="range" min="0" max="180" value="${s.min}" data-i="${i}" data-f="min"><b>${s.min}°</b></div>
   <div class="rng"><span>Máximo</span><input type="range" min="0" max="180" value="${s.max}" data-i="${i}" data-f="max"><b>${s.max}°</b></div>
   <div class="rng"><span>Pulso mín.</span><span class="mono">${s.us[0]} µs</span><span></span></div>
   <div class="rng"><span>Pulso máx.</span><span class="mono">${s.us[1]} µs</span><span></span></div>
   <label class="sw"><input type="checkbox" data-i="${i}" data-f="inv" ${s.inv?'checked':''}> Invertir sentido</label>
   <div class="cta"><button class="btn" data-t="${s.id}">Probar (barrido corto)</button></div></div>`).join('');
}
$('#servoCards').addEventListener('input',e=>{const i=e.target.dataset.i,f=e.target.dataset.f;if(i===undefined)return;const s=S.servos[i];
  if(f==='inv')s.inv=e.target.checked;else{let v=+e.target.value;if(f==='min')v=Math.min(v,s.max-5);else v=Math.max(v,s.min+5);e.target.value=v;s[f]=v;e.target.nextElementSibling.textContent=v+'°'}
  send({cmd:'calibrar_servo',val:{id:s.id,min:s.min,max:s.max,inv:s.inv}})});
$('#servoCards').addEventListener('click',e=>{const b=e.target.closest('[data-t]');if(!b)return;send({cmd:'probar_servo',val:b.dataset.t});logEv('Probando '+b.dataset.t);
  const k=b.dataset.t,sv=S.servos.find(x=>x.id===k);S.cal.servos=true;let t=0;const iv=setInterval(()=>{t+=.1;S.act[k]=sv.min+(sv.max-sv.min)*(.5-.5*Math.cos(t*Math.PI*2/1.2));if(t>1.2){clearInterval(iv)}},50)});

/* ---------- ENTRENAMIENTO ---------- */
const TR={on:false,fase:1,intentos:0,aciertos:0,hold:0,paused:false,hist:[],t:0,fin:false,pool:[]};
const FASES=[['Fase 1 · conocer la señal','Contrae y observa cómo sube la barra.',[0,100],0],['Fase 2 · control aislado','Contrae hasta la <em>zona verde</em> y sostén 1,5 s.',[40,70],10],['Fase 3 · control en tarea','Cierra la mano y suéltala cuando se te indique.',[35,80],10]];
$('#trFases').innerHTML=FASES.map((f,i)=>`<button data-f="${i+1}">${f[0]}</button>`).join('');
$('#trFases').addEventListener('click',e=>{const b=e.target.closest('button');if(b){TR.fase=+b.dataset.f;trStart()}});
function trStart(){TR.on=true;TR.intentos=0;TR.aciertos=0;TR.hold=0;TR.hist=[];TR.fin=false;TR.paused=false;$('#trPause').textContent='Pausar';trDraw(0)}
$('#trPause').onclick=()=>{TR.paused=!TR.paused;$('#trPause').textContent=TR.paused?'Continuar':'Pausar'};
$('#trEnd').onclick=()=>{TR.fin=true;$('#trInstr').textContent='Sesión terminada. Buen trabajo.'};
$('#dolA').oninput=e=>$('#dolAv').textContent=e.target.value;$('#dolB').oninput=e=>$('#dolBv').textContent=e.target.value;
function trDraw(dt){
  const F=FASES[TR.fase-1],z=F[2],pct=S.emg.pct;
  $$('#trFases button').forEach(b=>b.classList.toggle('on',+b.dataset.f===TR.fase));
  $('#trFase').textContent=F[0];
  if(!TR.fin&&!TR.paused&&dt){
    if(TR.fase>1&&TR.intentos<F[3]){
      if(pct>=z[0]&&pct<=z[1])TR.hold+=dt;else TR.hold=Math.max(0,TR.hold-dt*2);
      if(TR.hold>=1.5){TR.intentos++;TR.aciertos++;TR.hold=0;logEv('Intento acertado '+TR.intentos+'/'+F[3])}
      else if(pct>z[1]+15){TR.intentos++;TR.hold=0}
      if(TR.intentos>=F[3]){TR.fin=true}
    }
    TR.hist.push([TR.t+=dt,pct]);while(TR.hist.length&&TR.t-TR.hist[0][0]>12)TR.hist.shift();
  }
  if(!TR.fin)$('#trInstr').innerHTML=F[1]+(TR.fase>1&&TR.hold>0?' <span class="mono">('+TR.hold.toFixed(1)+' s)</span>':'');
  $('#trZone').style.left=z[0]+'%';$('#trZone').style.width=(z[1]-z[0])+'%';
  $('#trNow').style.width=pct+'%';$('#trLbl').textContent=pct.toFixed(0)+'%';
  $('#trInt').textContent=TR.intentos+'/'+(F[3]||'—');
  const ac=TR.intentos?Math.round(TR.aciertos/TR.intentos*100):0;$('#trPct').textContent=ac+'%';
  $('#sR').className='r'+(TR.intentos&&ac<60?' on':'');$('#sY').className='y'+(TR.intentos&&ac>=60&&ac<90?' on':'');$('#sG').className='g'+(TR.intentos&&ac>=90?' on':'');
  drawEmg($('#cvTrain'),TR.hist.map(p=>[p[0],p[1]]),{win:10,band:z,h:280});
}

/* ---------- SESIONES ---------- */
const PB={ses:null,pos:0,play:false,speed:1,scene:null};
PB.scene=new Scene3D($('#cvSess'),{h:360});
$('#recBtn').onclick=async()=>{
  if(!REC.on){REC.on=true;REC.t0=SIM.t;REC.frames=[];REC.acc=0;S.subj=$('#subjId').value||'S-001';$('#recBtn').textContent='■ Detener';logEv('Grabación iniciada')}
  else{REC.on=false;$('#recBtn').textContent='● Grabar';
    if(REC.frames.length>5){REC.sessions.unshift({id:S.subj,h:new Date().toTimeString().slice(0,8),frames:REC.frames,dur:REC.frames[REC.frames.length-1].t});selectSession(0)}
    logEv('Grabación detenida')}
  renderSessions()};
$('#sessDemo').onclick=()=>{
  const fr=[];for(let i=0;i<400;i++){const t=i*.05,p=clamp(46+54*Math.sin(t*.3-1.4),0,100),r=60*Math.sin(t*.52),em=clamp(Math.max(0,Math.sin(t*1.1))*70,0,100);
    const co=clamp((p-5)/85,0,1)*180,cl=em>35;
    fr.push({t,pct:em,mv:400+em*11,bp:p,br:r,rp:0,rr:0,relp:p,relr:r,codo:co,mun:r*.9,pasos:Math.round(r*.9*2048/360),ded:cl?100:0,ind:cl?70:0,pul:cl?120:0,est:cl?'cierre':'reposo'})}
  REC.sessions.unshift({id:'EJEMPLO',h:new Date().toTimeString().slice(0,8),frames:fr,dur:fr[fr.length-1].t});selectSession(0);renderSessions()};
function renderSessions(){
  $('#sessTb').innerHTML=REC.sessions.length?REC.sessions.map((s,i)=>`<tr><td>${esc(s.id)}</td><td>${s.h}</td><td>${s.dur.toFixed(1)} s</td><td><button class="btn sm" data-sel="${i}">Ver</button></td></tr>`).join(''):'<tr><td colspan="4" class="hint">Aún no hay sesiones. Graba una o carga la de ejemplo.</td></tr>'}
$('#sessTb').addEventListener('click',e=>{const b=e.target.closest('[data-sel]');if(b)selectSession(+b.dataset.sel)});
function selectSession(i){PB.ses=REC.sessions[i];PB.pos=0;PB.play=false;$('#plPlay').textContent='▶ Reproducir';$('#plTag').textContent=PB.ses.id+' · '+PB.ses.dur.toFixed(1)+' s'}
$('#plPlay').onclick=()=>{if(!PB.ses)return;PB.play=!PB.play;if(PB.play&&PB.pos>=PB.ses.dur)PB.pos=0;$('#plPlay').textContent=PB.play?'❚❚ Pausa':'▶ Reproducir'};
$('#plSpeed').addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;PB.speed=+b.dataset.s;$$('#plSpeed button').forEach(x=>x.classList.toggle('on',x===b))});
$('#plPos').oninput=e=>{if(PB.ses)PB.pos=e.target.value/1000*PB.ses.dur};
function frameAt(ses,t){const f=ses.frames;let i=Math.min(f.length-1,Math.max(0,Math.floor(t/.05)));return f[i]}
function renderSession(dt){
  if(PB.ses&&PB.play){PB.pos+=dt*PB.speed;if(PB.pos>=PB.ses.dur){PB.pos=PB.ses.dur;PB.play=false;$('#plPlay').textContent='▶ Reproducir'}}
  const ses=PB.ses;
  /* la escena de reproducción lee S.act/S.imu; se sustituye temporalmente por el cuadro */
  const bak={a:Object.assign({},S.act),i:JSON.parse(JSON.stringify(S.imu))};
  if(ses){const f=frameAt(ses,PB.pos);Object.assign(S.act,{codo:f.codo,muneca:f.mun,dedos:f.ded,indice:f.ind,pulgar:f.pul});S.imu.brazo.pitch=f.bp;S.imu.brazo.roll=f.br}
  PB.scene.subj=scene.subj;PB.scene.axes=scene.axes;PB.scene.render();
  Object.assign(S.act,bak.a);S.imu=bak.i;
  const data=ses?ses.frames.map(f=>[f.t,f.pct]):[];
  drawEmg($('#cvSessEmg'),data,{win:ses?Math.max(ses.dur,1):10,thr:true,cursor:ses?PB.pos:null,abs:true,h:120});
  if(ses){$('#plTime').textContent=PB.pos.toFixed(1)+' / '+ses.dur.toFixed(1)+' s';if(document.activeElement!==$('#plPos'))$('#plPos').value=PB.pos/ses.dur*1000}
}
function curCsv(){return PB.ses?framesCsv(PB.ses.frames):''}
$('#expCsv').onclick=()=>{const c=curCsv();if(!c){$('#expInfo').textContent='Elige primero una sesión.';return}
  $('#expInfo').textContent=saveBlob('sesion_'+PB.ses.id+'.csv',new Blob([c],{type:'text/csv'}))?'Descarga iniciada. Si no aparece, usa «Copiar CSV».':'Descarga bloqueada: usa «Copiar CSV».'};
$('#cpCsv').onclick=async()=>{const c=curCsv();if(!c){$('#expInfo').textContent='Elige primero una sesión.';return}
  try{await navigator.clipboard.writeText(c);$('#expInfo').textContent='CSV copiado al portapapeles.'}catch(e){$('#expInfo').textContent='El navegador bloqueó el portapapeles.'}};
let mr=null,chunks=[];
$('#expVid').onclick=()=>{
  const cv=$('#cvSess');
  if(mr&&mr.state==='recording'){mr.stop();return}
  try{const st=cv.captureStream(30);mr=new MediaRecorder(st,{mimeType:'video/webm'});chunks=[];mr.ondataavailable=e=>chunks.push(e.data);
    mr.onstop=()=>{$('#expVid').textContent='● Grabar video 3D';$('#expInfo').textContent=saveBlob('gemelo3d.webm',new Blob(chunks,{type:'video/webm'}))?'Video guardado.':'Descarga bloqueada.'};
    mr.start();$('#expVid').textContent='■ Detener video';$('#expInfo').textContent='Grabando la vista 3D…'}catch(e){$('#expInfo').textContent='Este navegador no permite grabar video.'}};

/* ---------- GUÍA POR VOZ: palabra clave + respuestas programadas ----------
   El botón inicia/detiene la sesión de escucha. Puedes saludar a "Samiultron"
   para activar una conversación hablada. No utiliza servicios de IA de pago.
   Los comandos al hardware usan el puente MQTT del servidor local.
   El bridge MQTT Python publica órdenes validadas y recibe telemetría.
   ATENCIÓN: una orden nunca debe saltarse límites ni el paro del firmware.
   ---------------------------------------------------------------------- */
const WAKE_PHRASE='Samiultrón';
const VZ={state:'idle',mic:false,t:0,lvl:0,awake:false,activeUntil:0,
  recognition:null,recognizing:false,pausedForSpeech:false,speaking:false,
  restartTimer:null,recoveryTimer:null,returnTimer:null,voiceSeq:0,recState:"idle"};
const VCH=[['Saludar','saludo'],['Puño','puno'],['Pinza','pinza'],['Abrir','abrir'],['Codo a 90°','codo90'],['Girar muñeca','girar20'],['Mover dedos','dedos'],['¿Cómo estás?','estado'],['¿Cómo funcionas?','funcion']];
$('#vChips').innerHTML=VCH.map(([t,k])=>`<button data-c="${k}">${t}</button>`).join('');
function say(who,txt){
  const d=document.createElement('div');d.className='msg '+(who==='u'?'u':'a');
  d.innerHTML='<small>'+(who==='u'?'Tú':'Samiultrón')+'</small>'+esc(txt);
  $('#chat').appendChild(d);$('#chat').scrollTop=$('#chat').scrollHeight;
  iaRemember(who==='u'?'user':'model',txt);
}
/* ---------- MODELO DE LENGUAJE (Gemini) Y VOZ (ElevenLabs) ----------
   El navegador NUNCA ve las claves: habla con server.py (/api/chat y /api/tts),
   que las lee de .env. Si el servidor no está (p. ej. «py -m http.server»),
   todo sigue funcionando con las respuestas programadas y la voz de Edge.
   El modelo de lenguaje SOLO conversa: los movimientos siguen pasando por
   vintent()/vmove(), que validan límites, paro y telemetría.
   ---------------------------------------------------------------------- */
const IA={llm:false,tts:false,model:'',history:[],seq:0,audio:null,audioUrl:''};
function iaRemember(role,text){
  IA.history.push({role,text:String(text)});
  if(IA.history.length>24)IA.history.splice(0,IA.history.length-24);
}
function iaLiveState(){
  const r=v=>Math.round(Number(v)||0);
  const st={modo:S.modo,paro_activo:!!S.paro,simulacion:!!S.sim,
    enlace:S.sim?'simulación':(S.wsOk?'MQTT conectado':'sin conexión'),
    codo_deg:r(S.act.codo),muneca_deg:r(S.act.muneca),dedos_deg:r(S.act.dedos),indice_deg:r(S.act.indice),pulgar_deg:r(S.act.pulgar),
    patron_agarre:(typeof PATRONES!=='undefined'&&PATRONES[S.patron])?PATRONES[S.patron].n:S.patron};
  if(S.emg)Object.assign(st,{emg_pct:r(S.emg.pct),emg_estado:S.emg.estado,calidad_senal_emg:S.emg.calidad});
  if(S.cal)st.calibracion=Object.assign({},S.cal);
  if(typeof sensorState==='function'){const s=sensorState();st.sensores_en_linea=(s.ref+s.brazo+s.emg)+' de 3';}
  if(S.params)st.umbrales_emg={on_pct:S.params.UMBRAL_ON,off_pct:S.params.UMBRAL_OFF};
  return st;
}
function iaUi(){
  const llm=$('#vLlm'),tts=$('#vTts'),tag=$('#vTag');
  if(llm)llm.textContent=IA.llm?'Gemini ('+IA.model+')':'sin servidor · respuestas programadas';
  if(tts)tts.textContent=SV.engine==='eleven'&&IA.tts?'ElevenLabs':'Voz de Edge';
  if(tag)tag.textContent=IA.llm?'versión 3SE · IA Gemini':'versión 3SE · respuestas programadas';
  const eng=$('#vEngine');
  if(eng&&eng.options){
    const opt=Array.from(eng.options).find(o=>o.value==='eleven');
    if(opt){opt.disabled=!IA.tts;opt.textContent=IA.tts?'ElevenLabs (voz personalizada)':'ElevenLabs (requiere server.py)';}
    eng.value=SV.engine==='eleven'&&IA.tts?'eleven':'edge';
  }
}
async function iaCheck(){
  if(typeof fetch!=='function')return;
  try{
    const r=await fetch('/api/status',{cache:'no-store'});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const j=await r.json();
    IA.llm=!!j.llm;IA.tts=!!j.tts;IA.model=j.llm_model||'';
    if(IA.tts&&!SV.engineChosen)SV.engine='eleven';
    if(IA.tts)vloadElevenVoices();
    logEv('Modelo de lenguaje: '+(IA.llm?'Gemini listo':'sin clave')+' · Voz: '+(IA.tts?'ElevenLabs lista':'voz de Edge'));
  }catch(e){
    IA.llm=false;IA.tts=false;
    logEv('Servidor de IA no encontrado: se usan respuestas programadas. Inicia «py server.py» para activar Gemini.','w');
  }
  iaUi();
}
async function iaAsk(){
  const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({messages:IA.history.slice(-16),state:iaLiveState()})});
  let j={};try{j=await r.json()}catch(e){}
  if(!r.ok||!j.text)throw new Error(j.error||('HTTP '+r.status));
  // Se limpia cualquier formato que no se pueda leer en voz alta.
  return String(j.text).replace(/[*_#`>]+/g,'').replace(/\s+\n/g,'\n').trim();
}
function iaStopAudio(){
  if(IA.audio){try{IA.audio.onended=IA.audio.onerror=null;IA.audio.pause()}catch(e){}IA.audio=null;}
  if(IA.audioUrl){try{URL.revokeObjectURL(IA.audioUrl)}catch(e){}IA.audioUrl='';}
}
function vcancelSpeech(){
  iaStopAudio();
  if(window.speechSynthesis)window.speechSynthesis.cancel();
}
function vstate(s,h){
  VZ.state=s;$('#vState').textContent={idle:'En espera',listen:'Escuchando',think:'Procesando',speak:'Hablando'}[s];
  $('#vDot').className='dot'+(s==='idle'?' bad':'');
  if(h)$('#vHint').textContent=h;
}
function vnormalize(s){return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
  .replace(/[¿?¡!.,;:]/g,' ').replace(/\s+/g,' ').trim();}
// Reconoce saludos variados y variantes comunes del nombre en español.
function vwakePhrase(text){
  const t=vnormalize(text)
    .replace(/\b(?:sami|samy|sammy)\s+ultron\b/g,'samiultron')
    .replace(/\b(?:samyultron|sammyultron|samiutron)\b/g,'samiultron');
  const greeting='(?:hola|buenos dias|buen dia|buenas tardes|buenas noches|buenas|saludos|que tal|hey|ey|oye|despierta|muy buenas)';
  const match=new RegExp('^(?:'+greeting+'\\s+)?(?:el\\s+)?samiultron(?=\\s|$)').exec(t);
  return match?{command:t.slice(match[0].length).trim()}:null;
}
function vmatch(s,patterns){return patterns.some(r=>r.test(s));}
// Identidad de Samiultrón, versión 3SE. Los nombres se reordenan en cada consulta.
const SAMI_INFO={
  nombre:'Samiultrón',
  nombreCompleto:'El Samiultrón',
  version:'3SE',
  creadores:['Samuel Diaz','Sebastian Salazar','Sofia Echeverry','Eliana Acevedo'],
  modeloProyecto:'Prototipo de brazo robótico mioeléctrico con sensores EMG e IMU, controlado mediante ESP32',
  colorFavorito:'rojo' // Personalidad programada, no preferencia de una IA.
};
let ultimoOrdenCreadores='';
function samiCreadoresAleatorios(){
  const nombres=[...SAMI_INFO.creadores];
  // Fisher-Yates: cambia el orden sin añadir ni omitir nombres.
  for(let i=nombres.length-1;i>0;i--){
    const j=Math.floor(Math.random()*(i+1));
    [nombres[i],nombres[j]]=[nombres[j],nombres[i]];
  }
  // Evita repetir exactamente el mismo orden en dos respuestas consecutivas.
  const orden=nombres.join('|');
  if(nombres.length>1&&orden===ultimoOrdenCreadores){
    [nombres[0],nombres[1]]=[nombres[1],nombres[0]];
  }
  ultimoOrdenCreadores=nombres.join('|');
  return nombres.length>1?nombres.slice(0,-1).join(', ')+' y '+nombres.at(-1):nombres[0]||'';
}
const PREGUNTAS=[
 {test:[/^(hola|buenos dias|buenas tardes|buenas noches|saludame)$/],
  answer:()=>`Saludos. Soy ${SAMI_INFO.nombre}, versión ${SAMI_INFO.version}, asistente robótico de este proyecto. Puedo responder preguntas programadas y controlar posturas de la mano, el codo y la muñeca.`},
 {test:[/^(quien eres|como te llamas|cual es tu nombre|presentate|que eres)$/],
  answer:()=>`Me llamo ${SAMI_INFO.nombre}, también conocido como ${SAMI_INFO.nombreCompleto}. Soy el asistente virtual de este brazo robótico, versión ${SAMI_INFO.version}.`},
 {test:[/^(que puedes hacer|cuales son tus funciones|que funciones tienes|en que puedes ayudarme)$/],
  answer:'Puedo responder preguntas sobre el proyecto, saludar, hacer puño o pinza, abrir la mano, mover los dedos, girar la muñeca y subir o posicionar el codo en grados.'},
 {test:[/^(que es la electromiografia|que es emg|que significa emg|que es una senal emg)$/],
  answer:'La electromiografía, o EMG, registra la actividad eléctrica asociada a los músculos. En este proyecto se usa para detectar la activación muscular y controlar la mano.'},
 {test:[/^(que es una esp32|que es la esp32|para que sirve la esp32|que hace la esp32)$/],
  answer:'La ESP32 es un microcontrolador que puede recibir información de sensores, comunicarse de forma inalámbrica y controlar los actuadores del brazo.'},
 {test:[/^(como funciona el brazo|como funciona este brazo|como funciona el brazo robotico|como funciona la mano robotica)$/],
  answer:'El sistema utiliza sensores de movimiento para interpretar la posición del brazo y señales musculares para detectar la intención de cerrar la mano. La ESP32 procesa los datos y controla los motores.'},
 {test:[/^(que es un sensor imu|que es una imu|para que sirve la imu|para que sirven los giroscopios)$/],
  answer:'La unidad de medición inercial, o IMU, combina sensores como acelerómetros y giroscopios para estimar la orientación y el movimiento.'},
 {test:[/^(como se calibra el brazo|para que sirve la calibracion|que es la calibracion)$/],
  answer:'La calibración ayuda a establecer la posición de referencia, los rangos de movimiento y los umbrales de la señal muscular antes de utilizar el brazo.'},
 {test:[/^(quienes son tus creadores|dime (?:los nombres de )?tus creadores|quien(?:es)? te (?:creo|crearon|desarrollo|desarrollaron|programo|programaron)|quienes te hicieron|quien es tu creador)$/],
  answer:()=>SAMI_INFO.creadores.length
    ? 'Mis creadores son '+samiCreadoresAleatorios()+'.'
    : 'Los nombres de mis creadores aún no están configurados en mi sistema.'},
 {test:[/^(que modelo de proyecto eres|cual es tu modelo de proyecto|que tipo de proyecto eres|de que proyecto formas parte|que modelo eres|que version eres|cual es tu version|que version tienes|cual es tu modelo)$/],
  answer:()=>`Soy ${SAMI_INFO.nombre}, versión ${SAMI_INFO.version}. Formo parte de un ${SAMI_INFO.modeloProyecto}.`},
 {test:[/^(cual es tu color favorito|que color te gusta|que color prefieres|tienes un color favorito)$/],
  answer:()=> 'Mi color favorito es el '+SAMI_INFO.colorFavorito+'. Es parte de la personalidad que me han programado.'}
];
// Conversión local de números hablados en español: p. ej. «cuarenta y cinco», «ciento veinte».
const VN_SMALL={cero:0,uno:1,una:1,dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9,
  diez:10,once:11,doce:12,trece:13,catorce:14,quince:15,dieciseis:16,diecisiete:17,dieciocho:18,diecinueve:19,
  veinte:20,veintiuno:21,veintidos:22,veintitres:23,veinticuatro:24,veinticinco:25,veintiseis:26,veintisiete:27,veintiocho:28,veintinueve:29};
const VN_TENS={treinta:30,cuarenta:40,cincuenta:50,sesenta:60,setenta:70,ochenta:80,noventa:90};
function vspokenNumber(text){
  const tokens=text.split(/\s+/).filter(Boolean);
  for(let i=0;i<tokens.length;i++){
    let idx=i,sign=1,base=0;
    if(tokens[idx]==='menos'){sign=-1;idx++;}
    if(tokens[idx]==='cien'){return {found:true,value:sign*100};}
    if(tokens[idx]==='ciento'){base=100;idx++;}
    const w=tokens[idx];
    if(w in VN_SMALL){return {found:true,value:sign*(base+VN_SMALL[w])};}
    if(w in VN_TENS){
      let n=VN_TENS[w];
      if(tokens[idx+1]==='y'&&tokens[idx+2] in VN_SMALL&&VN_SMALL[tokens[idx+2]]<10)n+=VN_SMALL[tokens[idx+2]];
      return {found:true,value:sign*(base+n)};
    }
    if(base)return {found:true,value:sign*base};
  }
  return {found:false,value:null};
}
function vdegrees(text){
  const raw=text.match(/(?:^|\s)(-?\d{1,3})(?=\s|$|°)/);
  if(raw)return {found:true,value:Number(raw[1])};
  return vspokenNumber(text);
}
// Frases corteses se interpretan como la misma orden sin depender de un modelo IA.
function vstripPolite(t){
  return t.replace(/^(?:(?:necesito|quiero|quisiera) que|(?:puedes|podrias|podrias por favor)|te pido que|por favor)\s+/,'')
          .replace(/\s+por favor$/,'').trim();
}
function vintent(text){
  const t=vstripPolite(vnormalize(text));
  if(vmatch(t,[/^(alto|detente|deten el brazo|para el brazo|parar|paro|paro de emergencia|stop)$/]))return {kind:'stop'};
  if(vmatch(t,[/^(adios|hasta luego|terminar conversacion|eso es todo)$/]))return {kind:'bye'};
  if(vmatch(t,[/^(saluda|haz un saludo|mueve la mano para saludar)$/]))return {kind:'motion',name:'saludo'};
  if(vmatch(t,[/^(puno|haz un puno|haz el puno|cierra la mano|cierra tu mano|forma un puno|cerrar la mano)$/]))return {kind:'motion',name:'puno'};
  if(vmatch(t,[/^(pinza|haz pinza|haz una pinza|haz la pinza|hacer pinza)$/]))return {kind:'motion',name:'pinza'};
  if(vmatch(t,[/^(abrir|abre la mano|abre tu mano|abre los dedos|abrir la mano)$/]))return {kind:'motion',name:'abrir'};
  if(vmatch(t,[/^(mueve los dedos|muevas los dedos|mueve tus dedos|flexiona los dedos|flexiones los dedos|mover los dedos)$/]))return {kind:'motion',name:'dedos'};
  // La «mano» con grados se interpreta como el giro de la muñeca, no como cierre de los dedos.
  if(/^(?:mueve|muevas|pon|pones|coloca|coloques|lleva|lleves)\s+(?:la|tu)\s+mano\b/.test(t)){
    const n=vdegrees(t);return n.found?{kind:'motion',name:'muneca',target:n.value}:{kind:'missingAngle',joint:'mano'};
  }
  if(/^(?:gira|gires|mueve|muevas|rota|rotes|pon|coloca)\s+(?:la|tu)\s+muneca\b/.test(t)){
    const n=vdegrees(t),absolute=/\b(?:a|hasta)\s+(?:menos\s+)?(?:\d+|[a-z]+)\b/.test(t);
    const direction=/\bizquierda\b/.test(t)?-1:1;
    return {kind:'motion',name:'muneca',...(n.found?(absolute?{target:n.value}:{delta:direction*n.value}):{delta:direction*20})};
  }
  if(/^(?:levanta|levantes|sube|subas|eleva|eleves|flexiona|flexiones)\s+(?:el|tu)\s+codo\b/.test(t)){
    const n=vdegrees(t);return {kind:'motion',name:'codo',delta:n.found?n.value:20};
  }
  if(/^(?:baja|bajes|desciende)\s+(?:el|tu)\s+codo\b/.test(t)){
    const n=vdegrees(t);return {kind:'motion',name:'codo',delta:-(n.found?n.value:20)};
  }
  if(/^(?:codo a|mueve el codo a|pon el codo a|pon el codo en|flexiona el codo a|coloca el codo a|lleva el codo a)\b/.test(t)){
    const n=vdegrees(t);return n.found?{kind:'motion',name:'codo',target:n.value}:{kind:'missingAngle',joint:'codo'};
  }
  const q=PREGUNTAS.find(item=>vmatch(t,item.test));
  return q?{kind:'answer',answer:typeof q.answer==='function'?q.answer():q.answer}:{kind:'unknown'};
}
/* ---------- Voz de Samiultron: grave, pausada, configurable ---------- */
const SV={voiceURI:'',pitch:0.65,rate:0.86,voices:[],engine:'edge',engineChosen:false,elevenVoice:'',elevenSpeed:0.90,elevenStability:0.55,elevenStyle:0.10};
function vvoiceScore(v){
  const n=v.name.toLowerCase(),l=v.lang.toLowerCase();
  let score=l==='es-co'?35:l.startsWith('es-')?25:0;
  if(/pablo|alvaro|álvaro|dario|darío|alonso|carlos|jorge|diego|raul|raúl|enrique|pedro|miguel|antonio|felipe|gonzalo|arturo|ricardo|andres|andrés|male|masculin/.test(n))score+=80;
  if(/natural|online/.test(n))score+=12;
  if(v.default)score+=2;
  return score;
}
function vpopulateVoices(){
  const synth=window.speechSynthesis,select=$('#vVoice');
  if(!synth||!select)return;
  SV.voices=synth.getVoices().filter(v=>v.lang.toLowerCase().startsWith('es'));
  SV.voices.sort((a,b)=>vvoiceScore(b)-vvoiceScore(a));
  // Las voces pueden aparecer tras el evento voiceschanged.
  select.innerHTML='';
  if(!SV.voices.length){
    const opt=document.createElement('option');opt.value='';opt.textContent='Sin voces en español detectadas';select.appendChild(opt);
    SV.voiceURI='';return;
  }
  for(const v of SV.voices){
    const opt=document.createElement('option');opt.value=v.voiceURI;
    opt.textContent=v.name+' ('+v.lang+')';select.appendChild(opt);
  }
  if(!SV.voices.some(v=>v.voiceURI===SV.voiceURI))SV.voiceURI=SV.voices[0].voiceURI;
  select.value=SV.voiceURI;
}
function vprepareSpeech(txt){return String(txt).replace(/Samiultr[oó]n/gi,'Sami Ultrón');}
function vvoice(txt){
  const synth=window.speechSynthesis;
  if((!synth||!window.SpeechSynthesisUtterance)&&!(SV.engine==='eleven'&&IA.tts)){vstate(VZ.mic?'listen':'idle',VZ.mic?'Di «Samiultrón».':'Voz no disponible en este navegador.');return;}
  const voiceSeq=++VZ.voiceSeq;
  VZ.pausedForSpeech=true;VZ.speaking=true;
  clearTimeout(VZ.restartTimer);
  vstopRecognition();
  vcancelSpeech();
  let done=false;
  const finish=()=>{
    if(done||voiceSeq!==VZ.voiceSeq)return;done=true;
    iaStopAudio();
    VZ.pausedForSpeech=false;VZ.speaking=false;
    if(VZ.awake)VZ.activeUntil=Date.now()+20000;
    if(VZ.mic){vstate('listen',VZ.awake?'Puedes preguntarme algo más.':'Di «Samiultrón» para comenzar.');vrestart(500)}
    else vstate('idle','Pulsa el micrófono para activar la escucha.');
  };
  if(SV.engine==='eleven'&&IA.tts&&typeof fetch==='function'&&typeof Audio==='function'){
    vstate('think','Generando la voz de Samiultrón…');
    velevenSpeak(txt,voiceSeq,finish).catch(err=>{
      if(done||voiceSeq!==VZ.voiceSeq)return;
      logEv('ElevenLabs no disponible ('+(err&&err.message||err)+'): se usa la voz de Edge','w');
      vbrowserSpeak(txt,voiceSeq,finish);
    });
    return;
  }
  vbrowserSpeak(txt,voiceSeq,finish);
}
async function velevenSpeak(txt,voiceSeq,finish){
  const r=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:vprepareSpeech(txt),voice:{voice_id:SV.elevenVoice||undefined,speed:SV.elevenSpeed,stability:SV.elevenStability,style:SV.elevenStyle}})});
  if(!r.ok){let j={};try{j=await r.json()}catch(e){}throw new Error(j.error||('HTTP '+r.status));}
  const blob=await r.blob();
  if(voiceSeq!==VZ.voiceSeq)return; // otra respuesta o el micrófono se apagó mientras tanto
  iaStopAudio();
  IA.audioUrl=URL.createObjectURL(blob);
  const audio=new Audio(IA.audioUrl);IA.audio=audio;
  audio.onended=finish;
  audio.onerror=()=>{if(IA.audio===audio){iaStopAudio();vbrowserSpeak(txt,voiceSeq,finish)}};
  vstate('speak','Samiultrón está hablando…');
  await audio.play();
}
function vbrowserSpeak(txt,voiceSeq,finish){
  const synth=window.speechSynthesis;
  if(!synth||!window.SpeechSynthesisUtterance){finish();return;}
  if(voiceSeq!==VZ.voiceSeq)return;
  synth.cancel();
  vstate('speak','Samiultrón está hablando…');
  const u=new SpeechSynthesisUtterance(vprepareSpeech(txt));
  u.lang='es-CO';u.rate=SV.rate;u.pitch=SV.pitch;u.volume=1;
  const voices=synth.getVoices();
  u.voice=voices.find(v=>v.voiceURI===SV.voiceURI)||
    voices.filter(v=>v.lang.toLowerCase().startsWith('es')).sort((a,b)=>vvoiceScore(b)-vvoiceScore(a))[0]||null;
  if(u.voice)u.lang=u.voice.lang;
  u.onend=finish;u.onerror=finish;
  try{synth.speak(u)}catch(e){finish()}
}
async function vloadElevenVoices(){
  const select=$('#vElevenVoice');
  select.replaceChildren(new Option('Consultando voces de ElevenLabs…',''));
  try{
    const r=await fetch('/api/voices',{cache:'no-store'});
    const j=await r.json();
    if(!r.ok)throw new Error(j.error||'No se pudieron consultar las voces');
    const voices=j.voices||[];
    select.replaceChildren(new Option('Voz predeterminada de .env',''));
    for(const v of voices){
      select.add(new Option(v.name+(v.category?' · '+v.category:''),v.id));
    }
    if(voices.some(v=>v.id===SV.elevenVoice))select.value=SV.elevenVoice;
    else{SV.elevenVoice='';select.value='';}
    $('#vElevenInfo').textContent=voices.length+' voces disponibles. Escucha la prueba antes de usarla.';
  }catch(e){
    select.replaceChildren(new Option('Solo voz de .env (error al listar)',''));
    SV.elevenVoice='';
    $('#vElevenInfo').textContent=e.message+' · Revisa la clave o los permisos de ElevenLabs.';
  }
}
$('#vElevenVoice').addEventListener('change',e=>{SV.elevenVoice=e.target.value;});
for(const [id,prop,label] of [
  ['vElevenSpeed','elevenSpeed','vElevenSpeedV'],
  ['vElevenStability','elevenStability','vElevenStabilityV'],
  ['vElevenStyle','elevenStyle','vElevenStyleV']]){
  $('#'+id).addEventListener('input',e=>{
    SV[prop]=Number(e.target.value);$('#'+label).textContent=SV[prop].toFixed(2);
  });
}
$('#vElevenRefresh').addEventListener('click',vloadElevenVoices);
$('#vVoice').addEventListener('change',e=>{SV.voiceURI=e.target.value});
$('#vEngine').addEventListener('change',e=>{SV.engine=e.target.value==='eleven'&&IA.tts?'eleven':'edge';SV.engineChosen=true;iaUi()});
$('#vPitch').addEventListener('input',e=>{SV.pitch=+e.target.value;$('#vPitchV').textContent=SV.pitch.toFixed(2)});
$('#vRate').addEventListener('input',e=>{SV.rate=+e.target.value;$('#vRateV').textContent=SV.rate.toFixed(2)});
$('#vVoiceTest').addEventListener('click',()=>vvoice('Soy Samiultrón, versión 3SE. Sistema de asistencia robótica activado. Estoy preparado para responder tus preguntas.'));
if(window.speechSynthesis){
  vpopulateVoices();
  if(typeof window.speechSynthesis.addEventListener==='function')window.speechSynthesis.addEventListener('voiceschanged',vpopulateVoices);
}
function vrespond(txt){say('a',txt);vvoice(txt)}
function vsetMode(mode){S.modo=mode;if(!S.sim)send({cmd:'modo',val:mode});}
function vsetServo(k,v){
  S.man[k]=v;
  const slider=$(`#manualSliders input[data-k="${k}"]`),value=$('#mv-'+k);
  if(slider)slider.value=v;
  if(value)value.textContent=v+'°';
  if(!S.sim)send({cmd:'servo_manual',val:{k,v}});
}
const VM_LIMITS={codo:[0,135],muneca:[-90,90],dedos:[0,100],indice:[0,70],pulgar:[0,120]};
function vtargetOk(k,v){const lim=VM_LIMITS[k];return lim&&Number.isInteger(v)&&v>=lim[0]&&v<=lim[1];}
function vcurrent(k){
  // Preferir la posición telemétrica real; si ya está en manual, usar el último objetivo.
  return S.modo==='manual'?S.man[k]:S.act[k];
}
function vmanualReady(){
  if(S.modo==='manual')return;
  // Evita que al cambiar a modo manual el resto de articulaciones se vayan a cero.
  const before={};
  for(const k of Object.keys(VM_LIMITS)){
    const [lo,hi]=VM_LIMITS[k];before[k]=clamp(Math.round(S.act[k]||0),lo,hi);
  }
  vsetMode('manual');
  for(const [k,v] of Object.entries(before))vsetServo(k,v);
}
function vmove(intent){
  const name=typeof intent==='string'?intent:intent.name;
  if(S.paro)return 'El paro de seguridad está activado. No puedo mover el brazo.';
  if(!S.sim&&(!S.wsOk||!S.mqttReady))return 'El brazo no está listo para movimiento real. Revisa MQTT y los actuadores en Ajustes.';
  if(!S.sim&&Date.now()-(S._lastActuadoresAt||0)>5000)return 'No tengo lecturas recientes de los actuadores. No enviaré movimientos hasta recuperar la telemetría.';
  clearTimeout(VZ.returnTimer);
  if(name==='saludo'){
    const before=S.modo;vsetMode('saludo');
    VZ.returnTimer=setTimeout(()=>{if(!S.paro&&S.modo==='saludo')vsetMode(before)},4000);
    return S.sim?'Voy a saludar en la simulación.':'He enviado la orden de saludo al controlador.';
  }
  const poses={
    puno:{dedos:100,indice:70,pulgar:120},
    pinza:{dedos:0,indice:70,pulgar:120},
    abrir:{dedos:0,indice:0,pulgar:0},
    dedos:{dedos:35,indice:25,pulgar:40}
  };
  if(poses[name]){
    vmanualReady();
    if(['puno','pinza','abrir'].includes(name)){
      S.patron=name;if(!S.sim)send({cmd:'patron',val:name});
    }
    for(const [k,v] of Object.entries(poses[name]))vsetServo(k,v);
    const titles={puno:'Cerrando la mano',pinza:'Formando una pinza',abrir:'Abriendo la mano',dedos:'Flexionando suavemente los dedos'};
    return titles[name]+(S.sim?' en la simulación.':'. He enviado las posiciones al controlador.');
  }
  if(name==='codo'||name==='muneca'){
    const k=name,base=Number(vcurrent(k));
    if(!Number.isFinite(base))return 'No conozco la posición actual de '+(k==='codo'?'codo':'muñeca')+'.';
    const target='target' in intent?intent.target:Math.round(base+intent.delta);
    if(!vtargetOk(k,target)){
      const [lo,hi]=VM_LIMITS[k];
      return 'Movimiento rechazado. El rango programado para '+(k==='codo'?'el codo':'la muñeca')+' es de '+lo+' a '+hi+' grados.';
    }
    vmanualReady();vsetServo(k,target);
    return 'Moviendo '+(k==='codo'?'el codo':'la muñeca')+' hasta '+target+' grados'+(S.sim?' en la simulación.':'. Orden enviada al controlador; esperando confirmación física.');
  }
  return 'Ese movimiento no está programado.';
}
function vprocess(txt){
  if(!String(txt).trim())return;
  say('u',txt);vstate('think','Procesando…');
  const intent=vintent(txt);
  const askSeq=++IA.seq; // una pregunta nueva invalida la respuesta pendiente del modelo
  if(intent.kind==='stop'){
    clearTimeout(VZ.returnTimer);
    if(!S.paro)setParo(true);
    vrespond(S.sim?'He activado el paro de software en la simulación.':'He solicitado el paro del brazo. Comprueba el estado del controlador.');
  } else if(intent.kind==='bye'){
    VZ.awake=false;VZ.activeUntil=0;
    vrespond('Hasta luego. Vuelve a decir Samiultrón cuando me necesites.');
  } else if(intent.kind==='answer')vrespond(intent.answer);
  else if(intent.kind==='motion')vrespond(vmove(intent));
  else if(intent.kind==='missingAngle')vrespond('Indica a cuántos grados debo mover '+(intent.joint==='mano'?'la muñeca':'el codo')+'. Por ejemplo, mueve la mano a 30 grados.');
  else if(IA.llm&&typeof fetch==='function'){
    // Pregunta libre: la responde Gemini con el conocimiento del proyecto y la telemetría actual.
    vstate('think','Samiultrón está pensando…');
    iaAsk().then(answer=>{
      if(askSeq===IA.seq)vrespond(answer);
    }).catch(err=>{
      logEv('Gemini: '+(err&&err.message||err),'w');
      if(askSeq===IA.seq)vrespond('No pude conectarme con mi módulo de lenguaje en este momento. Puedo seguir ejecutando los comandos programados.');
    });
  }
  else vrespond('Lo siento, esa pregunta no está programada. Para conversar libremente, inicia el servidor con «py server.py». Puedes preguntarme qué funciones tengo.');
}
function vhear(transcript){
  const raw=String(transcript).trim();
  if(!raw||VZ.pausedForSpeech)return;
  logEv('Voz reconocida: '+raw,'t');
  const wake=vwakePhrase(raw);
  if(wake){
    VZ.awake=true;VZ.activeUntil=Date.now()+20000;
    if(wake.command){vprocess(wake.command);return;}
    say('u',raw);
    vrespond(`Saludos. Soy ${SAMI_INFO.nombre}, versión ${SAMI_INFO.version}. Sistema de asistencia robótica activado. Puedo responder preguntas sobre este proyecto y ejecutar movimientos programados de los dedos, la muñeca y el codo. ¿En qué puedo ayudarte?`);
    return;
  }
  if(!VZ.awake||Date.now()>VZ.activeUntil){
    VZ.awake=false;
    vstate('listen','Escuché: «'+raw+'». Para comenzar, di «Samiultron».');return;
  }
  VZ.activeUntil=Date.now()+20000;
  vprocess(raw);
}
// Estado centralizado: no se invoca start() antes de recibir onend.
// Esto evita el error de Chrome "recognition has already started".
function vstopRecognition(){
  clearTimeout(VZ.restartTimer);
  if(!VZ.recognition)return;
  if(VZ.recState==='starting'||VZ.recState==='listening'){
    VZ.recState='stopping';
    try{VZ.recognition.abort()}catch(e){VZ.recState='idle'}
  }
}
function vrestart(delay=450){
  clearTimeout(VZ.restartTimer);
  if(!VZ.mic||VZ.pausedForSpeech||!VZ.recognition)return;
  VZ.restartTimer=setTimeout(()=>{
    if(!VZ.mic||VZ.pausedForSpeech||!VZ.recognition)return;
    // Incluso si onstart aún no llegó, start() ya pudo haberse ejecutado.
    if(VZ.recState!=='idle')return;
    const rec=VZ.recognition;
    VZ.recState='starting'; // Marcar ANTES de llamar a start().
    try{
      rec.start();
      vstate('listen','Iniciando escucha… Di «Samiultrón».');
    }catch(e){
      // En Chrome un error de estado puede ocurrir durante la transición.
      // Se aborta y se espera a onend; NO se desconecta el botón del micrófono.
      if(e.name==='InvalidStateError'||/already started|ya ha comenzado/i.test(e.message||'')){
        VZ.recState='stopping';
        vstate('think','Reiniciando reconocimiento de voz…');
        try{rec.abort()}catch(err){}
        clearTimeout(VZ.recoveryTimer);
        VZ.recoveryTimer=setTimeout(()=>{
          if(VZ.recognition===rec&&VZ.recState==='stopping'){
            // Recuperación de servicios que no emiten onend tras abort().
            rec.onend=null;rec.onstart=null;rec.onresult=null;rec.onerror=null;
            VZ.recognition=null;VZ.recState='idle';VZ.recognizing=false;
            if(VZ.mic&&!VZ.pausedForSpeech&&vinit())vrestart(450);
          }
        },1500);
      }else{
        VZ.recState='idle';VZ.mic=false;VZ.awake=false;vbutton();
        vstate('idle','No se pudo comenzar el reconocimiento: '+(e.message||e.name));
      }
    }
  },delay);
}
function vbutton(){
  $('#mic').classList.toggle('on',VZ.mic);
  $('#mic').setAttribute('aria-pressed',String(VZ.mic));
  $('#mic').setAttribute('aria-label',VZ.mic?'Desactivar escucha':'Activar escucha');
  $('#mic').title=VZ.mic?'Detener escucha':'Escuchar saludos dirigidos a Samiultrón';
}
function vinit(){
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!Recognition)return false;
  const rec=new Recognition();
  rec.lang='es-CO';
  // Las frases cortas son más estables con sesiones individuales, que se reinician al finalizar.
  rec.continuous=false;rec.interimResults=true;rec.maxAlternatives=1;
  VZ.recState='idle';VZ.recognizing=false;
  rec.onstart=()=>{
    if(VZ.recognition!==rec)return;
    VZ.recState='listening';VZ.recognizing=true;
    if(!VZ.pausedForSpeech)vstate('listen',VZ.awake?'Te escucho.':'Escuchando… Di «Samiultrón».');
  };
  rec.onspeechstart=()=>{
    if(VZ.recognition===rec&&!VZ.pausedForSpeech)vstate('listen','Voz detectada. Reconociendo palabras…');
  };
  rec.onresult=e=>{
    if(VZ.recognition!==rec||VZ.pausedForSpeech)return;
    for(let i=e.resultIndex;i<e.results.length;i++){
      const result=e.results[i];if(!result||!result[0])continue;
      const txt=result[0].transcript.trim();
      if(result.isFinal){
        vhear(txt);
        // Durante la respuesta, se pausa el reconocedor para evitar el eco.
        if(VZ.pausedForSpeech)break;
      }else if(txt){
        vstate('listen','Estoy oyendo: «'+txt+'»');
      }
    }
  };
  rec.onerror=e=>{
    if(VZ.recognition!==rec)return;
    if(e.error==='aborted')return;
    if(e.error==='no-speech'){
      if(VZ.mic&&!VZ.pausedForSpeech)vstate('listen','No detecté palabras. Continuaré escuchando…');
      return;
    }
    const err=e.error||'desconocido';
    logEv('Error del servicio de reconocimiento: '+err,'w');
    if(['not-allowed','service-not-allowed','audio-capture','network','language-not-supported'].includes(err)){
      VZ.mic=false;VZ.awake=false;vbutton();clearTimeout(VZ.restartTimer);
      vstate('idle','Error del reconocimiento ('+err+'). Revisa Chrome, internet y el micrófono.');
    }
  };
  rec.onend=()=>{
    if(VZ.recognition!==rec)return;
    clearTimeout(VZ.recoveryTimer);
    VZ.recState='idle';VZ.recognizing=false;
    if(VZ.mic&&!VZ.pausedForSpeech)vrestart(450);
  };
  VZ.recognition=rec;return true;
}
let vPermisoPendiente=false;
function vErrorMicrofono(e){
  const code=e&&e.name||'Error desconocido';
  if(code==='NotAllowedError'||code==='PermissionDeniedError'||code==='SecurityError')
    return 'Acceso denegado ('+code+'). Revisa el permiso de micrófono en Chrome y Windows.';
  if(code==='NotFoundError'||code==='DevicesNotFoundError')
    return 'No se encontró un micrófono ('+code+'). Revisa Configuración > Sistema > Sonido > Entrada.';
  if(code==='NotReadableError'||code==='TrackStartError')
    return 'El micrófono no se pudo abrir ('+code+'). Cierra otras aplicaciones que lo estén utilizando.';
  return 'No se pudo activar el micrófono ('+code+'): '+(e.message||'revisa los permisos del navegador.');
}
async function vtoggle(){
  if(vPermisoPendiente)return;
  if(VZ.mic){
    VZ.mic=false;VZ.awake=false;VZ.activeUntil=0;
    clearTimeout(VZ.restartTimer);clearTimeout(VZ.recoveryTimer);
    vstopRecognition();vbutton();
    ++VZ.voiceSeq;++IA.seq;
    vcancelSpeech();
    VZ.pausedForSpeech=false;VZ.speaking=false;
    vstate('idle','Micrófono desactivado. Pulsa para activar.');return;
  }
  if(!window.isSecureContext||!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){
    vstate('idle','Necesitas http://localhost o HTTPS y un navegador compatible.');return;
  }
  if(!VZ.recognition&&!vinit()){
    vstate('idle','Este navegador no admite SpeechRecognition. Prueba Chrome o Edge actualizado.');return;
  }
  vPermisoPendiente=true;
  vstate('think','Comprobando permiso del micrófono…');
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    stream.getTracks().forEach(track=>track.stop());
  }catch(e){
    vPermisoPendiente=false;
    vstate('idle',vErrorMicrofono(e));
    logEv('Permiso del micrófono: '+(e.name||e.message),'w');
    return;
  }
  vPermisoPendiente=false;
  VZ.mic=true;VZ.awake=false;vbutton();
  vstate('listen','Micrófono autorizado. Activando reconocimiento…');
  // Solo vrestart llama start(), y lo hace cuando el anterior ya terminó.
  vrestart(120);
}
$('#mic').onclick=vtoggle;
$('#vChips').addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  const txt={saludo:'Saluda',puno:'Haz un puño',pinza:'Haz pinza',abrir:'Abre la mano',codo90:'Pon el codo a 90 grados',girar20:'Gira la muñeca',dedos:'Mueve los dedos',estado:'¿Cómo estás ahora mismo? Resume tu estado actual.',funcion:'¿Cómo funcionas por dentro?'}[b.dataset.c];
  if(txt)vprocess(txt); // los botones y el chat escrito no necesitan palabra clave
});
$('#vSend').onclick=()=>{const txt=$('#vText').value;$('#vText').value='';vprocess(txt)};
$('#vText').addEventListener('keydown',e=>{if(e.key==='Enter')$('#vSend').click()});
function drawOrb(dt){
  const {g,w,h}=fit($('#cvOrb'),200);g.clearRect(0,0,w,h);VZ.t+=dt;
  const tgt=VZ.state==='listen'?.8:VZ.state==='speak'?.6:VZ.state==='think'?.25:.08;VZ.lvl+=(tgt-VZ.lvl)*.1;
  const cx=w/2,cy=h/2,col=VZ.state==='speak'?C.or:C.cy,N=64;
  for(let k=0;k<3;k++){g.strokeStyle=k?'rgba(82,214,236,.25)':col;g.lineWidth=k?1:2;g.beginPath();
    for(let i=0;i<=N;i++){const a=i/N*Math.PI*2,r=40+k*14+VZ.lvl*18*Math.sin(a*(3+k)+VZ.t*(2+k))+Math.sin(a*2-VZ.t)*3;const x=cx+Math.cos(a)*r*1.5,y=cy+Math.sin(a)*r*.9;i?g.lineTo(x,y):g.moveTo(x,y)}g.closePath();g.stroke()}
}
function renderVoz(dt){
  drawOrb(dt);
  if(!window._vs)window._vs=new Scene3D($('#cvVoz'),{h:260});
  window._vs.subj=false;window._vs.axes=false;window._vs.render();
  $('#vLink').textContent=S.sim?'Simulación':(S.wsOk?'MQTT conectado':'Sin conexión con el brazo');
}
say('a','Samiultrón 3SE en espera. Activa el micrófono y salúdame diciendo Hola Samiultrón, Oye Samiultrón o simplemente Samiultrón. Puedes darme órdenes de movimiento o preguntarme lo que quieras sobre mí.');

/* ---------- AJUSTES ---------- */
function buildParams(){
  if($('#params').children.length)return syncParams();
  $('#params').innerHTML=PARAM_GROUPS.map(([g,ps])=>`<div style="grid-column:1/-1;font:600 15px var(--head);letter-spacing:.12em;text-transform:uppercase;color:var(--cy);margin-top:8px">${g}</div>`+
   ps.map(([k,t,a,b,st,hint])=>`<div class="param"><label><span>${t}</span><b id="pv-${k}">${S.params[k]}</b></label><input type="range" min="${a}" max="${b}" step="${st}" value="${S.params[k]}" data-k="${k}" aria-label="${t}"><small>${hint}</small></div>`).join('')).join('');
}
function syncParams(){for(const k in S.params){const el=$(`#params [data-k="${k}"]`);if(el){el.value=S.params[k];$('#pv-'+k).textContent=S.params[k]}}}
$('#params').addEventListener('input',e=>{const k=e.target.dataset.k;if(!k)return;let v=+e.target.value;
  if(k==='SENTIDO'||k==='CODO_SENTIDO')v=v>=0?1:-1;
  ultimoAjuste=Date.now();S.params[k]=v;$('#pv-'+k).textContent=v;send({cmd:'parametro',val:{k,v}});setThr()});
$('#simOn').onchange=e=>{S.sim=e.target.checked;if(S.sim)logEv('Simulación activada: no se publicarán comandos MQTT','w')};
$('#wsGo').onclick=mqttConnect;
$('#mqttPing').onclick=async()=>{
  try{
    const r=await fetch('/api/mqtt/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({cmd:'ping'})});
    const j=await r.json();if(!r.ok)throw new Error(j.error||'HTTP '+r.status);
    logEv('Ping MQTT publicado · id '+j.id+' · esperando respuesta ESP32','t');
  }catch(e){logEv('Prueba MQTT falló: '+e.message,'w');}
};
$('#failBrazo').onchange=e=>{S.fail.brazo=e.target.checked;logEv(e.target.checked?'IMU del brazo sin señal':'IMU del brazo restablecida',e.target.checked?'e':'')};
$('#failEmg').onchange=e=>{S.fail.emg=e.target.checked;logEv(e.target.checked?'Electrodo EMG desconectado':'Electrodo EMG restablecido',e.target.checked?'e':'')};
$('#montaje').onclick=()=>{S.mount={eje:$('#ejeLargo').value,invCodo:$('#invCodo').checked,invMun:$('#invMun').checked};send({cmd:'montaje',val:S.mount});logEv('Montaje aplicado (eje '+S.mount.eje+')')};
$('#factory').onclick=async()=>{const v=await modal('Restablecer valores de fábrica','Se perderán todos los parámetros y calibraciones de este usuario.',[['Cancelar',0],['Restablecer',1,'pri']]);
  if(v){Object.assign(S.params,DEF);S.cal={sensores:false,imu:false,codo:false,emg:false,servos:false};S.mv={base:400,max:1500};syncParams();setThr();ultimoAjuste=Date.now();if(!S.sim&&S.wsOk)for(const k of ['UMBRAL_ON','UMBRAL_OFF','UMBRAL_ON','CERRADO_MIN_MS','SALUDO_CODO','SALUDO_AMP','SALUDO_HZ'])send({cmd:'parametro',val:{k,v:DEF[k]}});logEv('Valores de fábrica restablecidos','w')}};

/* ---------- Bucle principal ---------- */
let last=performance.now(),acc=0,lastUi=0;
function frame(now){
  const dt=Math.min(.1,(now-last)/1000);last=now;acc+=dt;
  while(acc>=.02){simStep(.02);pushHist();acc-=.02}
  if(now-lastUi>33){
    renderStatus();
    if(cur==='panel')renderPanel();
    else if(cur==='calibrar'){renderChecks();drawMap();drawCalEmg()}
    else if(cur==='entrenamiento')trDraw(TR.on?(now-lastUi)/1000:0);
    else if(cur==='sesiones')renderSession((now-lastUi)/1000);
    else if(cur==='voz')renderVoz((now-lastUi)/1000);
    lastUi=now;
  }
  requestAnimationFrame(frame);
}
setThr();renderSessions();buildServoCards();
logEv('Interfaz iniciada en modo simulación');
go(location.hash.slice(1)||'panel');
iaUi();iaCheck();
requestAnimationFrame(frame);
