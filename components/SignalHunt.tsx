import React, { useState } from 'react';
import { Gamepad2, Zap } from 'lucide-react';
import { Button } from './Button';

const TILES = Array.from({ length: 9 }, (_, index) => index);

export const SignalHunt: React.FC = () => {
  const [target, setTarget] = useState<number | null>(null);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);

  const start = () => {
    setStreak(0);
    setTarget(Math.floor(Math.random() * TILES.length));
  };

  const tapTile = (tile: number) => {
    if (target === null) return;
    if (tile !== target) {
      setStreak(0);
      return;
    }

    const nextStreak = streak + 1;
    setStreak(nextStreak);
    setBestStreak(Math.max(bestStreak, nextStreak));
    // Move to one of the other eight tiles after a hit.
    const offset = 1 + Math.floor(Math.random() * (TILES.length - 1));
    setTarget((target + offset) % TILES.length);
  };

  if (target === null) {
    return (
      <Button type="button" variant="outline" onClick={start} className="mt-6 inline-flex items-center gap-2 !text-sm">
        <Gamepad2 size={18} aria-hidden="true" />
        Play Signal Hunt
      </Button>
    );
  }

  return (
    <section aria-label="Signal Hunt" className="mt-6 w-full max-w-xs rounded-3xl border border-indigo-500/25 bg-slate-900/80 p-4 text-center">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="font-black text-white">Signal Hunt</h3>
        <button
          type="button"
          onClick={() => setTarget(null)}
          className="min-h-11 px-2 text-sm font-semibold text-slate-300 underline underline-offset-4 hover:text-white"
        >
          Stop playing
        </button>
      </div>
      <p className="mb-3 text-sm text-slate-300">Tap the lit tile. A miss resets your streak.</p>
      <div className="grid grid-cols-3 gap-2">
        {TILES.map(tile => (
          <button
            key={tile}
            type="button"
            aria-label={tile === target ? `Tile ${tile + 1}, lit` : `Tile ${tile + 1}`}
            onClick={() => tapTile(tile)}
            className={`flex h-14 touch-manipulation items-center justify-center rounded-xl border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${tile === target ? 'border-cyan-200 bg-cyan-300 text-slate-950' : 'border-slate-600 bg-slate-800 hover:bg-slate-700'}`}
          >
            {tile === target && <Zap size={23} aria-hidden="true" />}
          </button>
        ))}
      </div>
      <div className="mt-3 flex justify-between text-sm font-semibold text-slate-200" role="status">
        <span>Streak: {streak}</span>
        <span>Best: {bestStreak}</span>
      </div>
    </section>
  );
};
