import React, { useEffect, useRef, useState } from 'react';

const TILES = Array.from({ length: 9 }, (_, index) => index);
const randomTile = () => Math.floor(Math.random() * TILES.length);

export const SignalHunt: React.FC = () => {
  const [pattern, setPattern] = useState(() => [randomTile()]);
  const [phase, setPhase] = useState<'ready' | 'pause' | 'watch' | 'repeat' | 'missed'>('ready');
  const [frame, setFrame] = useState(0);
  const [matched, setMatched] = useState(0);
  const [pressedTile, setPressedTile] = useState<number | null>(null);
  const [missedTile, setMissedTile] = useState<number | null>(null);
  const pressTimer = useRef<number | undefined>(undefined);
  const startTimer = useRef<number | undefined>(undefined);
  const isWatching = phase === 'watch';
  const isWaitingToStart = phase === 'ready';
  const litTile = isWaitingToStart ? pattern[0] : isWatching && frame % 2 === 1 ? pattern[(frame - 1) / 2] : null;

  useEffect(() => {
    if (!isWatching) return;
    // Alternate a short blank frame and a longer flash, even when a tile repeats.
    const timer = window.setTimeout(() => {
      if (frame === pattern.length * 2) setPhase('repeat');
      else setFrame(frame + 1);
    }, frame % 2 === 0 ? 170 : 420);
    return () => window.clearTimeout(timer);
  }, [isWatching, frame, pattern.length]);

  useEffect(() => () => {
    window.clearTimeout(pressTimer.current);
    window.clearTimeout(startTimer.current);
  }, []);

  const playPattern = () => {
    setFrame(0);
    setMatched(0);
    setPhase('pause');
    window.clearTimeout(startTimer.current);
    startTimer.current = window.setTimeout(() => {
      setFrame(0);
      setPhase('watch');
    }, 750);
  };

  const showTryAgain = (tile: number) => {
    setMissedTile(tile);
    setPhase('missed');
    window.clearTimeout(startTimer.current);
    startTimer.current = window.setTimeout(() => {
      setMissedTile(null);
      setPhase('ready');
    }, 850);
  };

  const tapTile = (tile: number) => {
    if (isWatching || phase === 'pause') return;
    window.clearTimeout(pressTimer.current);
    setPressedTile(tile);
    pressTimer.current = window.setTimeout(() => setPressedTile(null), 140);
    if (isWaitingToStart) {
      if (tile === litTile) {
        // The first example tap starts the real game at round two. Players
        // should not have to repeat the one-square demo a second time.
        setPattern([randomTile(), randomTile()]);
        playPattern();
      } else {
        showTryAgain(tile);
      }
      return;
    }

    if (tile !== pattern[matched]) {
      setPattern([randomTile()]);
      showTryAgain(tile);
    } else if (matched + 1 === pattern.length) {
      setPattern([...pattern, randomTile()]);
      playPattern();
    } else {
      setMatched(matched + 1);
    }
  };

  const instruction = {
    ready: 'Tap the lit square to play.',
    pause: 'Get ready… watch the pattern.',
    watch: 'Watch the pattern.',
    repeat: 'Repeat the pattern in order.',
    missed: 'Try again.'
  }[phase];

  return (
    <section aria-label="Signal Hunt" className="mt-5 w-full max-w-[16rem] text-center">
      <div className="grid grid-cols-3 gap-2">
        {TILES.map(tile => (
          <button
            key={tile}
            type="button"
            aria-label={tile === litTile || tile === pressedTile ? `Tile ${tile + 1}, lit` : `Tile ${tile + 1}`}
            aria-disabled={isWatching}
            onClick={() => tapTile(tile)}
            className={`aspect-square touch-manipulation rounded-xl border transition duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${tile === pressedTile ? 'scale-95' : ''} ${tile === missedTile ? 'border-red-200 bg-red-500 shadow-[0_0_20px_rgba(248,113,113,0.55)] blur-[2px]' : tile === litTile ? 'border-green-100 bg-green-400 shadow-[0_0_20px_rgba(74,222,128,0.5)]' : tile === pressedTile ? 'border-cyan-100 bg-cyan-300 shadow-[0_0_20px_rgba(103,232,249,0.4)]' : 'border-slate-600 bg-slate-800'}`}
          />
        ))}
      </div>
      <p className="mt-3 text-sm text-slate-300" role="status">{instruction}</p>
      {!isWaitingToStart && <p className="mt-1 text-xs font-semibold text-slate-400">Round {pattern.length}</p>}
    </section>
  );
};
