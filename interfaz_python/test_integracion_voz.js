'use strict';
// Pruebas simuladas del motor de voz (no reemplazan una prueba con micrófono real).
const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const all=fs.readFileSync(__dirname+'/app.js','utf8');
const from=all.indexOf("const WAKE_PHRASE=");
const to=all.indexOf('/* ---------- AJUSTES ---------- */',from);
const script=all.slice(from,to);
const nodes=new Map();
function element(id=''){
  return {id,innerHTML:'',textContent:'',scrollTop:0,scrollHeight:500,
    classList:{toggle(){}},setAttribute(){},addEventListener(){},appendChild(child){(this.children||(this.children=[])).push(child)},
    value:'',title:'',dataset:{}};
}
const $=s=>{if(!nodes.has(s))nodes.set(s,element(s));return nodes.get(s)};
let counter=0, spoken=[];
class Recognition{
  constructor(){this.started=false;this.startCalls=0;Recognition.instances.push(this)}
  start(){this.startCalls++;counter++;if(this.started){const e=new Error('recognition has already started');e.name='InvalidStateError';throw e;}this.started=true;setTimeout(()=>this.onstart?.(),2)}
  abort(){if(this.started){this.started=false;setTimeout(()=>this.onend?.(),5)}}
  emit(txt){this.onresult?.({resultIndex:0,results:[{isFinal:true,0:{transcript:txt}}]})}
}
Recognition.instances=[];
class Utterance{constructor(text){this.text=text}}
const sent=[];
const context={
  console,setTimeout,clearTimeout,Date,Math,SpeechSynthesisUtterance:Utterance,
  window:{SpeechRecognition:Recognition,SpeechSynthesisUtterance:Utterance,isSecureContext:true,
    speechSynthesis:{cancel(){},speak(u){spoken.push(u.text);setTimeout(()=>u.onend?.(),10)},getVoices(){return []}}},
  navigator:{mediaDevices:{async getUserMedia(){return {getTracks(){return [{stop(){}}]}}}}},
  document:{createElement(){return element()}},
  $,
  esc:s=>s,
  S:{modo:'mioelectrico',paro:false,sim:true,wsOk:false,man:{codo:0,muneca:0,dedos:0,indice:0,pulgar:0},act:{codo:12,muneca:5,dedos:0,indice:0,pulgar:0},patron:'puno'},
  send(c){sent.push(c)},setParo(){},logEv(){},clamp:(v,lo,hi)=>Math.max(lo,Math.min(hi,v)),
  C:{or:'#aaa',cy:'#bbb'},fit(){return{g:{clearRect(){},beginPath(){},stroke(){},moveTo(){},lineTo(){},closePath(){},},w:200,h:200}},
  Scene3D:class {render(){}},
};
vm.createContext(context);
vm.runInContext(script,context);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await vm.runInContext('vtoggle()',context);
  await wait(220);
  assert.equal(vm.runInContext('VZ.recState',context),'listening');
  assert.equal(vm.runInContext('VZ.mic',context),true);
  const a=Recognition.instances[0];
  a.emit('prueba distinta');
  assert.match($('#vHint').textContent,/Escuché: «prueba distinta»/);
  a.emit('Hola, Samiultron');
  assert.ok(spoken.some(t=>t.includes('Soy Sami Ultrón')),'Debe presentarse');
  await wait(800);
  assert.equal(vm.runInContext('VZ.recState',context),'listening','Debe regresar a escuchar tras hablar');
  assert.equal(vm.runInContext('VZ.awake',context),true);
  a.emit('¿Qué puedes hacer?');
  assert.ok(spoken.some(t=>t.startsWith('Puedo responder preguntas')),'Debe responder pregunta conocida');
  await wait(800);
  // Desactivar y reactivar antes de que el evento onend termine.
  await vm.runInContext('vtoggle()',context);
  await vm.runInContext('vtoggle()',context);
  await wait(750);
  assert.equal(vm.runInContext('VZ.recState',context),'listening');
  assert.equal(vm.runInContext('VZ.mic',context),true);
  a.emit('Buenos días, Samiultron');
  assert.ok(spoken.length>=3);
  await wait(120);
  a.emit('Levanta el codo 25 grados');
  assert.equal(vm.runInContext('S.man.codo',context),37,'Eleva codo a 12 + 25');
  await wait(120);
  a.emit('Gira la muñeca');
  assert.equal(vm.runInContext('S.man.muneca',context),25,'Gira muñeca 5 + 20');
  await wait(120);
  a.emit('Mueve los dedos');
  assert.equal(vm.runInContext('S.man.dedos',context),35);
  assert.equal(vm.runInContext('S.man.codo',context),37,'El movimiento de dedos no reinicia el codo');
  await wait(120);
  a.emit('Mueve la mano 100 grados');
  assert.equal(vm.runInContext('S.man.muneca',context),25,'Fuera de rango no se ejecuta');
  assert.equal(counter,Recognition.instances.reduce((n,x)=>n+x.startCalls,0));
  console.log('OK: saludos Samiultron, pregunta, reanudación tras hablar y activación rápida sin inicios duplicados.');
  await vm.runInContext('vtoggle()',context);
})().catch(e=>{console.error(e);process.exitCode=1});
