import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const timers=new Map();let id=0;
const param=()=>({value:0,cancelScheduledValues(){},setTargetAtTime(){},setValueAtTime(){},exponentialRampToValueAtTime(){}});
class Context {
 state='running';currentTime=0;destination={};
 createGain(){return {gain:param(),connect(){},disconnect(){}}}
 createDynamicsCompressor(){return {threshold:param(),knee:param(),ratio:param(),attack:param(),release:param(),connect(){}}}
 createOscillator(){return {frequency:param(),connect(){},start(){},stop(){}}}
 async resume(){}
}
globalThis.localStorage={getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}};
globalThis.window={AudioContext:Context,setTimeout(fn,delay){timers.set(++id,{fn,delay});return id},clearTimeout(i){timers.delete(i)}};
const source=ts.transpileModule(readFileSync('services/audioService.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {AudioService}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const service=new AudioService();const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve()};
const bars=()=>[...timers.values()].filter(t=>t.delay===1900);
await service.playMusic('lobby');assert.equal(bars().length,1);
service.toggleMusicMute();assert.equal(bars().length,0);
// Advance all remaining scheduled callbacks beyond a music interval.
for(const [i,t] of [...timers]){timers.delete(i);t.fn()}
service.toggleMusicMute();await flush();assert.equal(bars().length,1);
service.toggleMusicMute();await service.playMusic('game');assert.equal(bars().length,0);
service.toggleMusicMute();await flush();assert.equal(service.musicType,'game');assert.equal(bars().length,1);
for(let i=0;i<10;i++)service.toggleMusicMute();await flush();assert.equal(bars().length,1);
assert.equal(service.getSfxMuted(),false);service.toggleSfxMute();assert.equal(service.getMusicMuted(),false);assert.equal(service.getSfxMuted(),true);
// Concurrent phase changes must leave only the latest scheduler.
await Promise.all([service.playMusic('lobby'),service.playMusic('game')]);assert.equal(bars().length,1);assert.equal(service.musicType,'game');
console.log('Audio regression checks passed: delayed unmute, rapid toggles, phase changes, storage failures, independent settings.');
