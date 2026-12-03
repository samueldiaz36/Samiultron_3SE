'use strict';
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const s=fs.readFileSync(__dirname+'/app.js','utf8');
const code=s.slice(s.indexOf('function vnormalize('),s.indexOf('/* ---------- Voz de Samiultron'));
const ctx=vm.runInNewContext(code+';({vnormalize,vintent,vwakePhrase,vdegrees,SAMI_INFO})');
const {vnormalize,vintent,vwakePhrase,vdegrees,SAMI_INFO}=ctx;
const test=[
 ['¿Qué puedes hacer?','answer'],['¿Qué es la electromiografía?','answer'],
 ['¿Qué es una ESP32?','answer'],['¿Para qué sirve la IMU?','answer'],
 ['¿Quiénes son tus creadores?','answer'],['¿Qué modelo de proyecto eres?','answer'],
 ['¿Cuál es tu color favorito?','answer'],
 ['Hola','answer'],['Haz un puño','motion','puno'],['Haz pinza','motion','pinza'],
 ['Cierra la mano','motion','puno'],['Abre la mano','motion','abrir'],
 ['Pon el codo a 90 grados','motion','codo'],
 ['Levanta el codo','motion','codo'],
 ['Levanta el codo 20 grados','motion','codo'],
 ['Necesito que levantes el codo 30 grados','motion','codo'],
 ['Gira la muñeca','motion','muneca'],
 ['Gira la muñeca 30 grados','motion','muneca'],
 ['Gira la muñeca hacia la izquierda','motion','muneca'],
 ['Mueve los dedos','motion','dedos'],
 ['Necesito que muevas la mano 45 grados','motion','muneca'],
 ['Mueve la mano cuarenta y cinco grados','motion','muneca'],
 ['Mueve la mano a 90 grados','motion','muneca'],
 ['Mueve la mano 100 grados','motion','muneca'],
 ['Mueve la mano','missingAngle'],
 ['Detente','stop'],['Adiós','bye'],
 ['Háblame del clima','unknown'],['abracadabra haz un puño','unknown']
];
for(const [txt,kind,name] of test){const i=vintent(txt);assert.equal(i.kind,kind,txt);if(name)assert.equal(i.name,name,txt)}
assert.equal(vintent('Mueve la mano cuarenta y cinco grados').target,45);
assert.equal(vintent('Mueve la mano ciento veinte grados').target,120);
assert.equal(vintent('Gira la muñeca hacia la izquierda').delta,-20);
assert.equal(vintent('Levanta el codo').delta,20);
assert.equal(vintent('Levanta el codo veinte grados').delta,20);
assert.equal(vintent('Baja el codo quince grados').delta,-15);
assert.equal(vintent('Gira la muñeca a 30 grados').target,30);
const creadores=['Samuel Diaz','Sebastian Salazar','Sofia Echeverry','Eliana Acevedo'];
let anterior='';
for(let k=0;k<30;k++){
  const respuesta=vintent('¿Quiénes son tus creadores?').answer;
  for(const nombre of creadores){
    assert.equal(respuesta.split(nombre).length-1,1,'Debe aparecer una sola vez: '+nombre);
  }
  assert.ok(!anterior||anterior!==respuesta,'El orden debe cambiar entre consultas consecutivas');
  anterior=respuesta;
}
assert.match(vintent('¿Qué modelo de proyecto eres?').answer,/versión 3SE/);
assert.match(vintent('¿Qué modelo de proyecto eres?').answer,/EMG e IMU/);
assert.match(vintent('¿Cuál es tu versión?').answer,/versión 3SE/);
assert.match(vintent('¿Cómo te llamas?').answer,/Samiultrón/);
assert.match(vintent('¿Cuál es tu color favorito?').answer,/rojo/);
for(const greeting of [
 'Samiultron','Samiultrón','El Samiultrón','Hola, El Samiultrón','Hola, Samiultron','Buenos días, Samiultron',
 'Buenas tardes Samiultron','Buenas noches Samiultron','Oye Samiultron',
 'Hey Samiultron','Qué tal, Samiultron','Saludos Samiultron',
 'Despierta Samiultron','Sami Ultrón','Hola, Samy Ultron','Hola, Sammy Ultron'
]){const w=vwakePhrase(greeting);assert.ok(w,'Debe despertar: '+greeting);assert.equal(w.command,'',greeting)}
assert.equal(vwakePhrase('Samiultron, mueve la mano cuarenta y cinco grados').command,'mueve la mano cuarenta y cinco grados');
assert.equal(vwakePhrase('Oye Samiultron, ¿qué puedes hacer?').command,'que puedes hacer');
for(const txt of ['Hola robot','Hola','Mi amigo se llama Samiultron','Hola, asistente'])assert.equal(vwakePhrase(txt),null,txt);
assert.equal(vnormalize('¡Buenas Noches, SAMIULTRON!'),'buenas noches samiultron');
console.log('OK: '+test.length+' intenciones, números hablados, preguntas, seguridad y activación por nombre.');
