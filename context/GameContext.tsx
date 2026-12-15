
import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { GamePhase, GameState, Player, GameConfig, GameContextType } from '../types';
import Peer, { DataConnection } from 'peerjs';
import { audioService } from '../services/audioService';
import { clearRoomSession, readGuestSession, saveRoomSession } from '../services/roomSession';
import { loadRoomIceServers } from '../services/roomIce';
import { startRoomHeartbeat } from '../services/roomHeartbeat';
import { generateClue, generateHostTopic, generateImposterGuess } from '../services/geminiService';

type GameAction = 
  | { type: 'SYNC_STATE'; state: GameState }
  | { type: 'JOIN_REQUEST'; player: Player }
  | { type: 'UPDATE_CONFIG'; config: Partial<GameConfig> }
  | { type: 'START_GAME' }
  | { type: 'SET_TOPIC'; topic: string; category: string; image?: string; manualImposterIds?: string[] }
  | { type: 'SUBMIT_CLUE'; playerId: string; text: string }
  | { type: 'SUBMIT_VOTE'; voterId: string; votedForId: string }
  | { type: 'START_VOTING' }
  | { type: 'CONFIRM_STARTER' }
  | { type: 'START_IMPOSTER_GUESS' }
  | { type: 'SUBMIT_GUESS'; guess: string }
  | { type: 'JUDGE_GUESS'; isCorrect: boolean }
  | { type: 'ACK_ROUND_END'; playerId: string }
  | { type: 'RESET_GAME' }
  | { type: 'ADD_BOT' }
  | { type: 'PLAYER_DISCONNECTED'; playerId: string }
  | { type: 'RECOVER_PLAYER'; playerId: string; recoveryAction: 'KICK' | 'AI' };

const GameContext = createContext<GameContextType | undefined>(undefined);

const INITIAL_STATE: GameState = {
  syncVersion: 0,
  gameCode: '',
  phase: GamePhase.HOME,
  players: [],
  config: { mode: 'IN_PERSON', incognitoHost: true, imposterCount: 1, cycles: 1 },
  currentTurnIndex: 0,
  clueRound: 1,
  currentHostId: null,
  hostIndex: 0,
  pastHostIds: [],
  currentCycle: 1,
  topic: '',
  category: '',
  clues: [],
  votes: {},
  imposterGuess: null,
  imposterGuessCorrect: null,
  winningPlayerId: null,
  nextPlayerTurnId: null,
  disconnectedPlayerId: null,
};

const PEER_PREFIX = 'imposter-deduction-v3-stable-';
const DISCONNECT_GRACE_MS = 45_000;
const RECONNECT_DELAYS_MS = [1200, 3000, 6000, 12000, 20000];
const playerNameKey = (name: string) => name.trim().toLowerCase();
const finishVotingIfReady = (state: GameState): GameState => {
  const voters = state.players.filter(p => (!p.isHost || state.config.incognitoHost) && !p.isDisconnected);
  if (!voters.every(p => state.votes[p.id])) return state;

  const votes = Object.values(state.votes);
  const players = state.players.map(p => ({ ...p, voteCount: votes.filter(id => id === p.id).length }));
  return { ...state, players, phase: GamePhase.REVEAL };
};

export const GameProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, setState] = useState<GameState>(INITIAL_STATE);
  const [isHost, setIsHost] = useState(false);
  const [myPlayerId, setMyPlayerId] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'reconnecting' | 'offline'>('offline');
  
  const peerRef = useRef<Peer | null>(null);
  const connectionsRef = useRef<DataConnection[]>([]);
  const hostConnRef = useRef<DataConnection | null>(null);
  const previousPhaseRef = useRef<GamePhase>(INITIAL_STATE.phase);
  const expectedRoomRef = useRef<string | null>(null);
  // Peer callbacks outlive React renders. These refs keep their view of the
  // room current instead of closing over the state from the initial render.
  const stateRef = useRef<GameState>(INITIAL_STATE);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectionGeneration = useRef(0);
  const stopGuestMonitoring = useRef<(() => void) | null>(null);
  const admittedConnections = useRef(new Map<DataConnection, string>());
  const disconnectTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const disconnectedScores = useRef(new Map<string, number>());
  const retiredScores = useRef(new Map<string, number>());

  // BOT AUTO-INTELLIGENCE Logic
  useEffect(() => {
    if (!isHost) return;

    // AI Host: Automated Topic Selection
    if (state.phase === GamePhase.TOPIC_SELECTION) {
        const currentHost = state.players.find(p => p.id === state.currentHostId);
        if (currentHost?.isBot) {
            const timer = setTimeout(async () => {
                const { topic, category } = await generateHostTopic();
                dispatch({ type: 'SET_TOPIC', topic, category });
            }, 3000);
            return () => clearTimeout(timer);
        }
    }

    // Role Reveal: Bots ready up instantly
    if (state.phase === GamePhase.ROLE_REVEAL) {
        const botsToReady = state.players.filter(p => p.isBot && !p.isReady);
        if (botsToReady.length > 0) {
            const timer = setTimeout(() => {
                botsToReady.forEach(bot => dispatch({ type: 'ACK_ROUND_END', playerId: bot.id }));
            }, 2000);
            return () => clearTimeout(timer);
        }
    }

    // Clues: Bots provide AI-generated clues
    if (state.phase === GamePhase.CLUES) {
        const currentPlayer = state.players[state.currentTurnIndex];
        if (currentPlayer?.isDisconnected) {
            dispatch({ type: 'SUBMIT_CLUE', playerId: currentPlayer.id, text: 'Clue skipped while disconnected.' });
            return;
        }
        if (currentPlayer && currentPlayer.isBot) {
            const timer = setTimeout(async () => {
                const role = currentPlayer.isImposter ? 'IMPOSTER' : 'INNOCENT';
                const clueText = await generateClue(role, state.topic, state.category);
                dispatch({ type: 'SUBMIT_CLUE', playerId: currentPlayer.id, text: clueText });
            }, 3000);
            return () => clearTimeout(timer);
        }
    }

    // Voting: Bots cast votes automatically
    if (state.phase === GamePhase.VOTING) {
        const botsToVote = state.players.filter(p => p.isBot && (!p.isHost || state.config.incognitoHost) && !state.votes[p.id]);
        if (botsToVote.length > 0) {
            const timer = setTimeout(() => {
                // Bots pick one by one to feel more natural
                const bot = botsToVote[0];
                const candidates = state.players.filter(p => (!p.isHost || state.config.incognitoHost) && p.id !== bot.id);
                if (candidates.length > 0) {
                    const target = candidates[Math.floor(Math.random() * candidates.length)];
                    dispatch({ type: 'SUBMIT_VOTE', voterId: bot.id, votedForId: target.id });
                }
            }, 2000 + (Math.random() * 3000));
            return () => clearTimeout(timer);
        }
    }

    // Reveal Phase: Bot host needs to auto-transition after animation (8-10 seconds)
    if (state.phase === GamePhase.REVEAL) {
        const currentHost = state.players.find(p => p.id === state.currentHostId);
        if (currentHost?.isBot) {
            const timer = setTimeout(() => {
                dispatch({ type: 'START_IMPOSTER_GUESS' });
            }, 10000);
            return () => clearTimeout(timer);
        }
    }

    // Imposter Guess: AI attempts to guess topic
    if (state.phase === GamePhase.IMPOSTER_GUESS) {
        const imposter = state.players.find(p => p.isImposter);
        if (imposter?.isDisconnected) {
            dispatch({ type: 'SUBMIT_GUESS', guess: 'No guess' });
            dispatch({ type: 'JUDGE_GUESS', isCorrect: false });
            return;
        }
        if (imposter?.isBot) {
            const timer = setTimeout(async () => {
                const clues = state.clues.map(c => c.text);
                const guess = await generateImposterGuess(state.category, clues);
                dispatch({ type: 'SUBMIT_GUESS', guess });
            }, 4000);
            return () => clearTimeout(timer);
        }
    }

    // Review Phase: Automated judgment for bot imposter
    if (state.phase === GamePhase.HOST_REVIEW) {
        const imposter = state.players.find(p => p.isImposter);
        const host = state.players.find(p => p.id === state.currentHostId);
        if (host?.isBot || imposter?.isBot) {
            const timer = setTimeout(() => {
                const isCorrect = Math.random() < 0.2;
                dispatch({ type: 'JUDGE_GUESS', isCorrect });
            }, 5000);
            return () => clearTimeout(timer);
        }
    }

    if (state.phase === GamePhase.SCOREBOARD) {
        const botsToReady = state.players.filter(p => p.isBot && !p.isReady);
        if (botsToReady.length > 0) {
            const timer = setTimeout(() => {
                botsToReady.forEach(bot => dispatch({ type: 'ACK_ROUND_END', playerId: bot.id }));
            }, 1500);
            return () => clearTimeout(timer);
        }
    }
  }, [state.phase, state.currentTurnIndex, isHost, state.players, state.currentHostId, state.votes]);

  useEffect(() => {
    if (state.phase === GamePhase.HOME || state.phase === GamePhase.LOBBY) {
      audioService.playMusic('lobby');
    } else {
      audioService.playMusic('game');
    }
  }, [state.phase]);

  useEffect(() => {
    const previousPhase = previousPhaseRef.current;
    if (previousPhase !== state.phase) {
      audioService.playSfx(state.phase === GamePhase.REVEAL ? 'reveal' : 'transition');
      previousPhaseRef.current = state.phase;
    }
  }, [state.phase]);

  const broadcastState = (newState: GameState) => {
    connectionsRef.current = connectionsRef.current.filter(conn => conn.open);
    connectionsRef.current.forEach(conn => {
      if (conn.open) {
        try {
          conn.send({ type: 'SYNC_STATE', state: newState });
        } catch {
          // A broken link must not prevent the other players from advancing.
          conn.close();
        }
      }
    });
  };

  const acceptSnapshot = (incoming: GameState) => {
    // DataConnections are reliable, but a reconnect can briefly leave two
    // connections alive. Never let an old snapshot send a client backwards.
    const normalized = { ...incoming, syncVersion: incoming.syncVersion ?? 0, config: { ...incoming.config, incognitoHost: true } };
    const isExpectedRoom = !expectedRoomRef.current || normalized.gameCode === expectedRoomRef.current;
    const isNewRoom = normalized.gameCode !== stateRef.current.gameCode;
    if (normalized.gameCode && isExpectedRoom && (isNewRoom || normalized.syncVersion > stateRef.current.syncVersion)) {
      stateRef.current = normalized;
      setState(normalized);
    }
  };

  const processAction = (action: GameAction, currentState: GameState): GameState => {
    switch (action.type) {
        case 'JOIN_REQUEST': {
            const waiting = currentState.waitingPlayers ?? [];
            const existingIdx = currentState.players.findIndex(p => p.id === action.player.id);
            if (existingIdx !== -1) {
                const updatedPlayers = [...currentState.players];
                updatedPlayers[existingIdx] = {
                    ...updatedPlayers[existingIdx],
                    avatarUrl: action.player.avatarUrl || updatedPlayers[existingIdx].avatarUrl,
                    score: action.player.score,
                    isBot: false,
                    isDisconnected: false
                };
                return { ...currentState, players: updatedPlayers, disconnectedPlayerId: updatedPlayers.find(p => p.isDisconnected)?.id ?? null };
            }
            const nextWaiting = waiting.filter(p => p.id !== action.player.id);
            if (currentState.phase === GamePhase.LOBBY || currentState.phase === GamePhase.TOPIC_SELECTION) {
                return { ...currentState, players: [...currentState.players, action.player], waitingPlayers: nextWaiting };
            }
            // Freeze the lineup once roles are assigned. New players can
            // connect now and get their role with everyone else next round.
            return { ...currentState, waitingPlayers: [...nextWaiting, action.player] };
        }
        
        case 'PLAYER_DISCONNECTED':
            if (currentState.waitingPlayers?.some(p => p.id === action.playerId)) {
                return {
                    ...currentState,
                    waitingPlayers: currentState.waitingPlayers.map(p => p.id === action.playerId ? { ...p, isDisconnected: true } : p)
                };
            }
            if (!currentState.players.some(p => p.id === action.playerId && !p.isDisconnected)) return currentState;
            return advanceAfterDeparture({
                ...currentState,
                disconnectedPlayerId: currentState.disconnectedPlayerId ?? action.playerId,
                players: currentState.players.map(p => p.id === action.playerId ? { ...p, isDisconnected: true } : p)
            });

        case 'RECOVER_PLAYER': {
            if (action.recoveryAction === 'KICK') {
                const kickedIdx = currentState.players.findIndex(p => p.id === action.playerId);
                if (kickedIdx === -1) return currentState;
                const remainingPlayers = currentState.players.filter(p => p.id !== action.playerId);
                const existingHost = remainingPlayers.find(p => p.id === currentState.currentHostId);
                const needsReplacementHost = !existingHost && currentState.phase !== GamePhase.LOBBY;
                const replacementHost = needsReplacementHost
                    ? (remainingPlayers.find(p => !p.isDisconnected && !p.isImposter) || remainingPlayers.find(p => !p.isDisconnected))
                    : existingHost;
                const nextHostId = replacementHost?.id || null;
                const remappedPlayers = remainingPlayers.map(p => ({
                    ...p,
                    isHost: p.id === nextHostId,
                    // A replacement moderator must acknowledge role reveal
                    // before the round can continue.
                    isReady: needsReplacementHost && p.id === nextHostId && currentState.phase === GamePhase.ROLE_REVEAL ? false : p.isReady
                }));
                const newState = {
                    ...currentState,
                    disconnectedPlayerId: remappedPlayers.find(p => p.isDisconnected)?.id ?? null,
                    currentHostId: nextHostId,
                    players: remappedPlayers
                };

                if (currentState.players[kickedIdx].isImposter && !remainingPlayers.some(p => p.isImposter)
                    && currentState.phase !== GamePhase.SCOREBOARD && currentState.phase !== GamePhase.WINNER) {
                    return { ...newState, phase: GamePhase.SCOREBOARD, imposterGuessCorrect: null, players: remappedPlayers.map(p => ({ ...p, isReady: false })) };
                }
                
                // Keep the turn on the same player when someone before them
                // leaves. If the active player leaves, move to the next
                // non-moderator instead of landing on the host index.
                if (remainingPlayers.length > 0 && kickedIdx < currentState.currentTurnIndex) {
                    newState.currentTurnIndex = Math.max(0, currentState.currentTurnIndex - 1);
                }
                if (newState.currentTurnIndex >= remainingPlayers.length) {
                    newState.currentTurnIndex = 0;
                }
                if (remainingPlayers.length > 0) {
                    let attempts = 0;
                    while (((newState.players[newState.currentTurnIndex].isHost && !currentState.config.incognitoHost) || newState.players[newState.currentTurnIndex].isDisconnected) && attempts < remainingPlayers.length) {
                        newState.currentTurnIndex = (newState.currentTurnIndex + 1) % remainingPlayers.length;
                        attempts += 1;
                    }
                }

                return advanceAfterDeparture(newState);
            } else {
                return {
                    ...currentState,
                    disconnectedPlayerId: currentState.players.find(p => p.isDisconnected && p.id !== action.playerId)?.id ?? null,
                    players: currentState.players.map(p => p.id === action.playerId ? { ...p, isDisconnected: false, isBot: true } : p)
                };
            }
        }

        case 'UPDATE_CONFIG':
            if (currentState.phase !== GamePhase.LOBBY) return currentState;
            return { ...currentState, config: { ...currentState.config, ...action.config, incognitoHost: true } };
        
        case 'ADD_BOT': {
             if (currentState.phase !== GamePhase.LOBBY) return currentState;
             audioService.playSfx('pop');
             const names = ["Unit-X", "Spark", "Gizmo", "Chip", "Bolt", "Nexus", "Circuit", "Pixel", "Droid", "Robo"];
             const botPlayer: Player = {
                id: "BOT-" + Math.random().toString(36).substr(2, 9),
                name: names[Math.floor(Math.random() * names.length)],
                avatarSeed: Math.random().toString(),
                isHost: false,
                isImposter: false,
                isBot: true,
                score: 0,
                voteCount: 0,
                isReady: false
             };
             return { ...currentState, players: [...currentState.players, botPlayer] };
        }

        case 'START_GAME': {
            if (currentState.phase !== GamePhase.LOBBY) return currentState;
            const connected = currentState.players.filter(p => !p.isDisconnected);
            if (connected.length < 3) return currentState;
            audioService.playSfx('success');
            const hostId = connected[Math.floor(Math.random() * connected.length)].id;
            return {
                ...currentState,
                players: currentState.players.map(p => ({
                    ...p, isHost: p.id === hostId, isImposter: false, voteCount: 0, isReady: false, score: 0
                })),
                currentHostId: hostId,
                pastHostIds: [hostId],
                currentCycle: 1,
                phase: GamePhase.TOPIC_SELECTION,
                clues: [],
                votes: {},
                topic: '',
            };
        }

        case 'SET_TOPIC': {
            if (currentState.phase !== GamePhase.TOPIC_SELECTION) return currentState;
            const hostId = currentState.currentHostId;
            const manualImposterIds = currentState.config.incognitoHost ? [] : (action.manualImposterIds ?? []);
            const players = [...currentState.players];
            const candidates = players.filter(p => p.id !== hostId && !p.isDisconnected);
            if (!candidates.length) return currentState;
            audioService.playSfx('pop');
            const selected = candidates.filter(p => manualImposterIds.includes(p.id));
            if (!selected.length) {
                const count = Math.min(currentState.config.imposterCount, candidates.length);
                while (selected.length < count) {
                    const index = Math.floor(Math.random() * candidates.length);
                    selected.push(candidates.splice(index, 1)[0]);
                }
            }

            const newPlayers = players.map(p => ({
                ...p,
                isHost: p.id === hostId,
                isImposter: selected.some(imposter => imposter.id === p.id),
                isReady: false
            }));

            const eligibleStarters = newPlayers.filter(p => !p.isDisconnected && (!p.isHost || currentState.config.incognitoHost));
            const tickets: number[] = [];
            eligibleStarters.forEach(p => {
                const count = p.isImposter ? 1 : 4; 
                const idx = players.findIndex(orig => orig.id === p.id);
                for (let i = 0; i < count; i++) tickets.push(idx);
            });
            const randomStarterIndex = tickets[Math.floor(Math.random() * tickets.length)];

            return {
                ...currentState,
                players: newPlayers,
                currentTurnIndex: randomStarterIndex,
                topic: action.topic,
                category: action.category,
                topicImage: action.image,
                phase: GamePhase.ROLE_REVEAL,
                imposterGuess: null,
                imposterGuessCorrect: null,
            };
        }
        
        case 'CONFIRM_STARTER':
            if (currentState.phase !== GamePhase.ROUND_STARTER) return currentState;
            return { ...currentState, phase: GamePhase.DISCUSSION };

        case 'START_VOTING':
             if (currentState.phase !== GamePhase.DISCUSSION) return currentState;
             audioService.playSfx('danger');
             return { ...currentState, phase: GamePhase.VOTING };

        case 'SUBMIT_CLUE': {
            if (currentState.phase !== GamePhase.CLUES) return currentState;
            audioService.playSfx('pop');
            const currentPlayer = currentState.players[currentState.currentTurnIndex];
            if (!currentPlayer || currentPlayer.id !== action.playerId || (currentPlayer.isHost && !currentState.config.incognitoHost)) return currentState;
            const newClues = [...currentState.clues, { playerId: currentPlayer.id, text: action.text, timestamp: Date.now() }];
            const activePlayerCount = currentState.players.length - (currentState.config.incognitoHost ? 0 : 1);
            const totalCluesNeeded = activePlayerCount * 2;
            let nIdx = (currentState.currentTurnIndex + 1) % currentState.players.length;
            let nRound = currentState.clueRound;
            if (currentState.players[nIdx].isHost && !currentState.config.incognitoHost) nIdx = (nIdx + 1) % currentState.players.length;
            if (newClues.length >= totalCluesNeeded) return { ...currentState, clues: newClues, phase: GamePhase.VOTING };
            if (newClues.length >= activePlayerCount) nRound = 2;
            return { ...currentState, clues: newClues, currentTurnIndex: nIdx, clueRound: nRound, phase: GamePhase.CLUES };
        }

        case 'SUBMIT_VOTE': {
            if (currentState.phase !== GamePhase.VOTING || currentState.votes[action.voterId]) return currentState;
            const voter = currentState.players.find(p => p.id === action.voterId);
            const candidate = currentState.players.find(p => p.id === action.votedForId);
            if (!voter || (voter.isHost && !currentState.config.incognitoHost) || voter.isDisconnected || !candidate || (candidate.isHost && !currentState.config.incognitoHost) || candidate.id === voter.id) return currentState;
            audioService.playSfx('vote');
            const newVotes = { ...currentState.votes, [action.voterId]: action.votedForId };
            return finishVotingIfReady({ ...currentState, votes: newVotes });
        }
        
        case 'START_IMPOSTER_GUESS':
             if (currentState.phase !== GamePhase.REVEAL) return currentState;
             return { ...currentState, phase: GamePhase.IMPOSTER_GUESS };

        case 'SUBMIT_GUESS':
             if (currentState.phase !== GamePhase.IMPOSTER_GUESS) return currentState;
             audioService.playSfx('pop');
             return { ...currentState, imposterGuess: action.guess, phase: GamePhase.HOST_REVIEW };

        case 'JUDGE_GUESS': {
            if (currentState.phase !== GamePhase.HOST_REVIEW) return currentState;
            if (action.isCorrect) audioService.playSfx('success');
            else audioService.playSfx('danger');
            const imposter = currentState.players.find(p => p.isImposter);
            if (!imposter) return currentState;

            const totalVotingPlayers = currentState.players.filter(p => (!p.isHost || currentState.config.incognitoHost)).length;
            const majorityVotedForImposter = imposter.voteCount > (totalVotingPlayers / 2);

            const newPlayers = currentState.players.map(p => {
                let roundPoints = 0;
                if (p.isHost && !currentState.config.incognitoHost) return p;
                if (p.isImposter) {
                    if (!majorityVotedForImposter) roundPoints += 2;
                    if (action.isCorrect) roundPoints += 1;
                } else {
                    const theirVote = currentState.votes[p.id];
                    if (theirVote === imposter.id) roundPoints += 1;
                }
                return { ...p, score: p.score + roundPoints, isReady: false };
            });
            return { ...currentState, players: newPlayers, imposterGuessCorrect: action.isCorrect, phase: GamePhase.SCOREBOARD };
        }

        case 'ACK_ROUND_END': {
             if (currentState.phase !== GamePhase.ROLE_REVEAL && currentState.phase !== GamePhase.SCOREBOARD) return currentState;
             audioService.playSfx('click');
             const updatedPlayers = currentState.players.map(p => (p.id === action.playerId) ? { ...p, isReady: true } : p);
             const readyPlayers = updatedPlayers.filter(p => p.isReady || p.isBot || p.isDisconnected);
             if (readyPlayers.length === updatedPlayers.length) {
                if (currentState.phase === GamePhase.ROLE_REVEAL) {
                    return { ...currentState, players: updatedPlayers.map(p => ({ ...p, isReady: false })), phase: currentState.config.mode === 'IN_PERSON' ? GamePhase.ROUND_STARTER : GamePhase.CLUES };
                }
                const waiting = currentState.waitingPlayers ?? [];
                const nextPlayers = [...updatedPlayers, ...waiting.filter(p => !p.isDisconnected)];
                let nextPastHosts = [...currentState.pastHostIds];
                let nextCycle = currentState.currentCycle;
                let availableHosts = nextPlayers.filter(p => !p.isDisconnected && !nextPastHosts.includes(p.id));
                if (availableHosts.length === 0) {
                    if (nextCycle < currentState.config.cycles) {
                        nextCycle += 1;
                        nextPastHosts = [];
                        availableHosts = nextPlayers.filter(p => !p.isDisconnected);
                    } else {
                        const sorted = [...updatedPlayers].sort((a,b) => b.score - a.score);
                        return { ...currentState, players: updatedPlayers, winningPlayerId: sorted[0].id, phase: GamePhase.WINNER };
                    }
                }
                const nextHost = availableHosts[Math.floor(Math.random() * availableHosts.length)];
                if (!nextHost) return { ...currentState, players: updatedPlayers };
                return { ...currentState, players: nextPlayers.map(p => ({ ...p, isHost: p.id === nextHost.id, isImposter: false, isReady: false, voteCount: 0 })), waitingPlayers: waiting.filter(p => p.isDisconnected), currentHostId: nextHost.id, pastHostIds: [...nextPastHosts, nextHost.id], currentCycle: nextCycle, phase: GamePhase.TOPIC_SELECTION, clues: [], votes: {}, topic: '', imposterGuess: null, imposterGuessCorrect: null };
             }
             return { ...currentState, players: updatedPlayers };
        }
        
        case 'RESET_GAME':
             return {
                 ...INITIAL_STATE,
                 gameCode: currentState.gameCode,
                 phase: GamePhase.LOBBY,
                 // Keep the existing PeerJS room and crew connected so
                 // PLAY AGAIN is a real lobby reset instead of an empty room.
                 players: [...currentState.players, ...(currentState.waitingPlayers ?? [])].filter(p => !p.isDisconnected).map(p => ({
                     ...p,
                     isHost: false,
                     isImposter: false,
                     isReady: false,
                     isDisconnected: false,
                     score: 0,
                     voteCount: 0
                 }))
             };
        default:
            return currentState;
    }
  };

  const advanceAfterDeparture = (nextState: GameState): GameState => {
    if (nextState.phase === GamePhase.VOTING) return finishVotingIfReady(nextState);
    if (nextState.phase === GamePhase.ROLE_REVEAL || nextState.phase === GamePhase.SCOREBOARD) {
      const connected = nextState.players.filter(p => !p.isDisconnected);
      if (connected.length && connected.every(p => p.isReady || p.isBot)) {
        return processAction({ type: 'ACK_ROUND_END', playerId: connected[0].id }, nextState);
      }
    }
    return nextState;
  };

  const applyHostAction = (action: GameAction) => {
    const processed = processAction(action, stateRef.current);
    // Invalid or duplicate packets are intentionally ignored. This is vital
    // after a browser briefly reconnects and replays a click.
    if (processed === stateRef.current) return;
    if (action.type === 'RECOVER_PLAYER' && action.recoveryAction === 'KICK') {
      const removed = stateRef.current.players.find(p => p.id === action.playerId);
      const savedScore = disconnectedScores.current.get(action.playerId);
      if (removed && savedScore !== undefined) {
        retiredScores.current.set(playerNameKey(removed.name), savedScore);
        disconnectedScores.current.delete(action.playerId);
      }
    }
    if (action.type === 'RESET_GAME') {
      disconnectedScores.current.clear();
      retiredScores.current.clear();
    }
    const nextState = { ...processed, syncVersion: stateRef.current.syncVersion + 1 };
    stateRef.current = nextState;
    setState(nextState);
    broadcastState(nextState);
  };

  const dispatch = (action: GameAction) => {
    if (isHost) applyHostAction(action);
    else if (hostConnRef.current?.open) hostConnRef.current.send(action);
  };

  const handleHostConnection = (conn: DataConnection) => {
    conn.on('data', (data: unknown) => {
      if (!stateRef.current.gameCode) return;
      const message = data as GameAction | { type: 'LEAVE_ROOM' } | { type: 'ROOM_CHECK'; syncVersion: number } | null;
      const roster = stateRef.current.players;
      if (message?.type === 'JOIN_REQUEST') {
        if (admittedConnections.current.has(conn)) return;
        const requested = message.player;
        if (typeof requested?.id !== 'string' || typeof requested.name !== 'string') return;
        const name = requested.name.trim();
        const nameKey = playerNameKey(name);
        const seats = [...roster, ...(stateRef.current.waitingPlayers ?? [])].filter(
          p => !p.isBot || disconnectedScores.current.has(p.id)
        );
        const matchingName = seats.filter(p => playerNameKey(p.name) === nameKey);
        const sameId = seats.find(p => p.id === requested.id && (!nameKey || playerNameKey(p.name) === nameKey));
        const previousSeat = sameId ?? (matchingName.length === 1 && (
          matchingName[0].isDisconnected || disconnectedScores.current.has(matchingName[0].id)
        ) ? matchingName[0] : undefined);
        if ((!name && !sameId) || (!previousSeat && matchingName.length > 0)) {
          conn.send({ type: 'JOIN_REJECTED', message: name ? 'That name is already in use. Choose a different name.' : 'Enter your name to join this room.' });
          return;
        }
        const player: Player = {
          id: previousSeat?.id ?? requested.id,
          name: previousSeat?.name ?? name,
          avatarSeed: previousSeat?.avatarSeed ?? requested.avatarSeed,
          avatarUrl: requested.avatarUrl ?? previousSeat?.avatarUrl,
          isHost: false, isImposter: false, isBot: false, isReady: false, voteCount: 0,
          score: previousSeat
            ? disconnectedScores.current.get(previousSeat.id) ?? previousSeat.score
            : retiredScores.current.get(nameKey) ?? 0
        };
        if (!previousSeat && [...roster, ...(stateRef.current.waitingPlayers ?? [])].some(p => p.id === player.id)) {
          conn.send({ type: 'JOIN_REJECTED', message: 'This player session is already in use.' });
          return;
        }

        admittedConnections.current.set(conn, player.id);
        connectionsRef.current.push(conn);
        clearTimeout(disconnectTimers.current.get(player.id));
        disconnectTimers.current.delete(player.id);
        disconnectedScores.current.delete(player.id);
        retiredScores.current.delete(nameKey);
        for (const [other, id] of admittedConnections.current) {
          if (other !== conn && id === player.id) {
            admittedConnections.current.delete(other);
            other.close();
          }
        }
        conn.send({ type: 'JOIN_ACCEPTED', playerId: player.id, roomCheck: true });
        applyHostAction({ type: 'JOIN_REQUEST', player });
        return;
      }
      const admittedId = admittedConnections.current.get(conn);
      if (message?.type === 'ROOM_CHECK') {
        if (!admittedId) return;
        const latest = stateRef.current;
        if (message.syncVersion !== latest.syncVersion) conn.send({ type: 'SYNC_STATE', state: latest });
        else conn.send({ type: 'ROOM_ALIVE' });
        return;
      }
      if (message?.type === 'LEAVE_ROOM' && admittedId) {
        const departing = roster.find(p => p.id === admittedId);
        if (departing && !departing.isDisconnected) disconnectedScores.current.set(admittedId, departing.score);
        applyHostAction({ type: 'PLAYER_DISCONNECTED', playerId: admittedId });
        return;
      }
      if (message && message.type !== 'LEAVE_ROOM' && message.type !== 'SYNC_STATE'
          && message.type !== 'PLAYER_DISCONNECTED' && message.type !== 'RECOVER_PLAYER'
          && roster.some(p => p.id === admittedId && !p.isBot && !p.isDisconnected)) {
        applyHostAction(message);
      }
    });
    conn.on('close', () => {
      connectionsRef.current = connectionsRef.current.filter(candidate => candidate !== conn);
      const playerId = admittedConnections.current.get(conn);
      admittedConnections.current.delete(conn);
      if (!playerId || [...admittedConnections.current.values()].includes(playerId)) return;

      const active = stateRef.current.players.find(p => p.id === playerId);
      if (!active) {
        applyHostAction({ type: 'PLAYER_DISCONNECTED', playerId });
        return;
      }
      if (active.isDisconnected) return;
      disconnectedScores.current.set(playerId, active.score);
      disconnectTimers.current.set(playerId, setTimeout(() => {
        disconnectTimers.current.delete(playerId);
        applyHostAction({ type: 'PLAYER_DISCONNECTED', playerId });
      }, DISCONNECT_GRACE_MS));
    });
  };

  const stopGuestConnection = () => {
    clearTimeout(reconnectTimerRef.current ?? undefined);
    stopGuestMonitoring.current?.();
    stopGuestMonitoring.current = null;
    hostConnRef.current = null;
  };

  const connectToHost = async (
    roomCode: string,
    player: Player,
    onReady?: () => void,
    onFailure?: (error: Error) => void,
    retryAttempt?: number
  ) => {
    const generation = ++connectionGeneration.current;
    stopGuestConnection();
    const previousPeer = peerRef.current;
    peerRef.current = null;
    previousPeer?.destroy();
    const code = roomCode.trim().toUpperCase();
    expectedRoomRef.current = code;
    setConnectionStatus('reconnecting');

    let peer: Peer | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof startRoomHeartbeat> | undefined;
    let removeIceListener: (() => void) | undefined;
    let stopped = false;
    let confirmed = false;
    let roomCheck = false;
    let acceptedId = player.id;
    const isCurrent = () => !stopped && generation === connectionGeneration.current;

    stopGuestMonitoring.current = () => {
      stopped = true;
      clearTimeout(timeout);
      heartbeat?.stop();
      removeIceListener?.();
      if (!confirmed) onFailure?.(new Error('The connection attempt was cancelled.'));
    };

    const scheduleRetry = (attempt: number) => {
      if (generation !== connectionGeneration.current) return;
      setConnectionStatus('reconnecting');
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
      reconnectTimerRef.current = setTimeout(() => {
        if (generation === connectionGeneration.current) {
          void connectToHost(code, { ...player, id: acceptedId }, undefined, undefined, attempt);
        }
      }, delay);
    };

    const fail = (error: Error, rejected = false) => {
      if (!isCurrent() || confirmed) return;
      stopped = true;
      clearTimeout(timeout);
      removeIceListener?.();
      stopGuestMonitoring.current = null;
      peerRef.current = null;
      peer?.destroy();
      if (retryAttempt !== undefined && !rejected) scheduleRetry(retryAttempt + 1);
      else {
        setConnectionStatus('offline');
        onFailure?.(error);
        if (!rejected && stateRef.current.gameCode === code) scheduleRetry(0);
      }
    };

    try {
      const iceServers = await loadRoomIceServers();
      if (!isCurrent()) return;
      peer = new Peer({ debug: 1, config: { iceServers } });
      peerRef.current = peer;
    } catch {
      fail(new Error('This browser could not start a room connection.'));
      return;
    }

    const handleConnectionLoss = () => {
      if (!isCurrent()) return;
      if (!confirmed) {
        fail(new Error('The connection to the host closed. Try joining again.'));
        return;
      }
      stopGuestConnection();
      const disconnectedPeer = peerRef.current;
      peerRef.current = null;
      disconnectedPeer?.destroy();
      scheduleRetry(0);
    };

    timeout = setTimeout(() => fail(new Error('Could not reach the host. Check the room code and ask the host to keep their game open.')), 28_000);
    peer.once('open', () => {
      if (!isCurrent()) return;
      const conn = peer?.connect(PEER_PREFIX + code, { reliable: true, metadata: { playerId: player.id } });
      if (!conn) {
        fail(new Error('Could not start the connection to the host.'));
        return;
      }
      conn.on('open', () => {
        if (!isCurrent()) return;
        conn.send({ type: 'JOIN_REQUEST', player });
      });
      const ice = conn.peerConnection;
      const checkIce = () => {
        if (ice?.iceConnectionState === 'failed' || ice?.iceConnectionState === 'closed') handleConnectionLoss();
      };
      ice?.addEventListener('iceconnectionstatechange', checkIce);
      removeIceListener = () => ice?.removeEventListener('iceconnectionstatechange', checkIce);

      conn.on('data', (data: unknown) => {
        if (!isCurrent()) return;
        const message = data as { type?: string; state?: GameState; message?: string; playerId?: string; roomCheck?: boolean };
        if (!confirmed && message?.type === 'JOIN_ACCEPTED' && message.playerId) {
          acceptedId = message.playerId;
          roomCheck = !!message.roomCheck;
        }
        if (message?.type === 'ROOM_ALIVE') heartbeat?.acknowledge();
        if (message?.type === 'SYNC_STATE' && message.state?.gameCode === code) {
          const snapshot = message.state;
          const seat = [...snapshot.players, ...(snapshot.waitingPlayers ?? [])].find(p => p.id === acceptedId);
          if (!confirmed) {
            if (!seat || seat.isDisconnected) return;
            confirmed = true;
            clearTimeout(timeout);
            hostConnRef.current = conn;
            setIsHost(false);
            setMyPlayerId(acceptedId);
            saveRoomSession({ code, id: acceptedId, name: seat.name, avatarUrl: seat.avatarUrl }, false);
            acceptSnapshot(snapshot);
            setConnectionStatus('connected');
            if (roomCheck) {
              heartbeat = startRoomHeartbeat(() => {
                if (!conn.open) handleConnectionLoss();
                else conn.send({ type: 'ROOM_CHECK', syncVersion: stateRef.current.syncVersion });
              }, handleConnectionLoss);
            }
            onReady?.();
          } else {
            heartbeat?.acknowledge();
            if (!seat && snapshot.syncVersion >= stateRef.current.syncVersion) leaveGame(true, code, acceptedId);
            else acceptSnapshot(snapshot);
          }
        }
        if (message?.type === 'ROOM_CLOSED') {
          if (confirmed) leaveGame(true, code, acceptedId);
          else fail(new Error('The host closed the room.'), true);
        }
        if (!confirmed && message?.type === 'JOIN_REJECTED') {
          fail(new Error(message.message || 'The host could not add you to this room.'), true);
        }
      });
      conn.on('close', handleConnectionLoss);
      conn.on('error', handleConnectionLoss);
    });
    peer.on('error', (err) => {
      if (!confirmed) fail(new Error(err.type === 'peer-unavailable' ? 'Room not found. Check the code and make sure the host is still in the game.' : 'Could not reach the connection service. Try again.'));
    });
  };

  const createGame = async (name: string, avatarUrl?: string) => {
    audioService.playMusic();
    const generation = ++connectionGeneration.current;
    stopGuestConnection();
    const previousPeer = peerRef.current;
    peerRef.current = null;
    previousPeer?.destroy();
    const iceServers = await loadRoomIceServers();
    if (generation !== connectionGeneration.current) throw new Error('Room creation was cancelled.');

    return new Promise<void>((resolve, reject) => {
      const code = Math.random().toString(36).substring(2, 7).toUpperCase();
      const playerId = Math.random().toString(36).substr(2, 9);
      const peer = new Peer(PEER_PREFIX + code, { debug: 1, config: { iceServers } });
      let opened = false;
      peerRef.current = peer;
      expectedRoomRef.current = code;
      const fail = (message: string) => {
        if (opened || peerRef.current !== peer) return;
        clearTimeout(timeout);
        peerRef.current = null;
        peer.destroy();
        reject(new Error(message));
      };
      const timeout = setTimeout(() => fail('Could not open a room. Check your connection and try again.'), 28_000);
      peer.once('open', () => {
        if (peerRef.current !== peer) return;
        opened = true;
        clearTimeout(timeout);
        const creatorPlayer: Player = { id: playerId, name, avatarSeed: Math.random().toString(), avatarUrl, isHost: false, isImposter: false, isBot: false, score: 0, voteCount: 0, isReady: false };
        const nextState = { ...INITIAL_STATE, gameCode: code, phase: GamePhase.LOBBY, players: [creatorPlayer] };
        stateRef.current = nextState;
        setState(nextState);
        setIsHost(true);
        setMyPlayerId(playerId);
        setConnectionStatus('connected');
        saveRoomSession({ code, id: playerId, name, avatarUrl }, true);
        resolve();
      });
      peer.on('disconnected', () => {
        setTimeout(() => {
          if (peerRef.current === peer && peer.disconnected && !peer.destroyed) peer.reconnect();
        }, 1500);
      });
      peer.on('error', (err) => fail(err.type === 'unavailable-id' ? 'Room code busy. Try again.' : 'Could not reach the connection service.'));
      peer.on('connection', conn => {
        if (peerRef.current === peer && opened) handleHostConnection(conn);
        else conn.close();
      });
    });
  };

  const joinGame = (code: string, name: string, avatarUrl?: string) => new Promise<void>((resolve, reject) => {
    audioService.playMusic();
    const normalizedCode = code.trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(normalizedCode)) {
      reject(new Error('Enter the five-character room code.'));
      return;
    }
    const saved = readGuestSession();
    const sameSeat = saved?.code === normalizedCode && playerNameKey(saved.name) === playerNameKey(name);
    const playerId = sameSeat ? saved.id : Math.random().toString(36).substr(2, 9);
    const player: Player = { id: playerId, name: name.trim(), avatarSeed: Math.random().toString(), avatarUrl, isHost: false, isImposter: false, isBot: false, score: 0, voteCount: 0, isReady: false };
    void connectToHost(normalizedCode, player, resolve, reject);
  });

  const reconnectGame = (code: string, playerId: string) => new Promise<void>((resolve, reject) => {
    if (isHost) {
      reject(new Error('This device is hosting the room.'));
      return;
    }
    const saved = readGuestSession();
    const currentSeat = stateRef.current.gameCode === code && myPlayerId === playerId
      ? [...stateRef.current.players, ...(stateRef.current.waitingPlayers ?? [])].find(p => p.id === playerId)
      : undefined;
    const profile = currentSeat ?? (saved?.code === code && saved.id === playerId ? saved : undefined);
    if (!profile) {
      reject(new Error('No saved seat for that room. Join with your room code and original name.'));
      return;
    }
    const player: Player = {
      id: playerId,
      name: profile.name,
      avatarSeed: Math.random().toString(),
      avatarUrl: profile.avatarUrl,
      isHost: false, isImposter: false, isBot: false, score: 0, voteCount: 0, isReady: false
    };
    void connectToHost(code, player, resolve, reject);
  });

  useEffect(() => {
    if (!state.gameCode || !myPlayerId) return;
    let trying = false;
    const resume = () => {
      if (trying || document.visibilityState !== 'visible') return;
      if (isHost) {
        const peer = peerRef.current;
        if (peer?.disconnected && !peer.destroyed) peer.reconnect();
        return;
      }
      if (connectionStatus !== 'offline') return;
      trying = true;
      void reconnectGame(state.gameCode, myPlayerId).catch(() => {}).finally(() => { trying = false; });
    };

    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [isHost, connectionStatus, state.gameCode, myPlayerId]);

  const leaveGame = (removed = false, roomCode?: string, playerId?: string) => {
      const conn = hostConnRef.current;
      const guests = connectionsRef.current.filter(guest => guest.open);
      ++connectionGeneration.current;
      stopGuestConnection();
      admittedConnections.current.clear();
      disconnectTimers.current.forEach(timer => clearTimeout(timer));
      disconnectTimers.current.clear();
      disconnectedScores.current.clear();
      retiredScores.current.clear();
      const peer = peerRef.current;
      peerRef.current = null;
      if (!removed && conn?.open) {
        // Give the reliable leave message time to reach the host before closing.
        conn.send({ type: 'LEAVE_ROOM' });
        setTimeout(() => peer?.destroy(), 500);
      } else if (isHost && guests.length) {
        guests.forEach(guest => guest.send({ type: 'ROOM_CLOSED' }));
        setTimeout(() => peer?.destroy(), 500);
      } else {
        peer?.destroy();
      }
      connectionsRef.current = [];
      expectedRoomRef.current = null;
      setIsHost(false);
      setMyPlayerId(null);
      setConnectionStatus('offline');
      stateRef.current = INITIAL_STATE;
      setState(INITIAL_STATE);
      if (removed || isHost) clearRoomSession(roomCode, playerId);
  };

  const handlePlayerRecovery = (playerId: string, action: 'KICK' | 'AI') => {
      if (!isHost || playerId === myPlayerId) return;
      audioService.playSfx('danger');
      dispatch({ type: 'RECOVER_PLAYER', playerId, recoveryAction: action });
  };

  const updateConfig = (config: Partial<GameConfig>) => dispatch({ type: 'UPDATE_CONFIG', config });
  const startGame = () => dispatch({ type: 'START_GAME' });
  const addBot = () => dispatch({ type: 'ADD_BOT' });
  const setTopic = (topic: string, category: string, image?: string, manualImposterIds?: string[]) => dispatch({ type: 'SET_TOPIC', topic, category, image, manualImposterIds });
  const finishRoleReveal = () => myPlayerId && dispatch({ type: 'ACK_ROUND_END', playerId: myPlayerId });
  const confirmStarter = () => dispatch({ type: 'CONFIRM_STARTER' });
  const startVoting = () => dispatch({ type: 'START_VOTING' });
  const confirmPassDevice = () => { };
  const startImposterGuess = () => dispatch({ type: 'START_IMPOSTER_GUESS' });
  const submitClue = (text: string) => myPlayerId && dispatch({ type: 'SUBMIT_CLUE', playerId: myPlayerId, text });
  const submitVote = (voterId: string, votedForId: string) => dispatch({ type: 'SUBMIT_VOTE', voterId, votedForId });
  const submitImposterGuess = (guess: string) => dispatch({ type: 'SUBMIT_GUESS', guess });
  const judgeImposterGuess = (isCorrect: boolean) => dispatch({ type: 'JUDGE_GUESS', isCorrect });
  const acknowledgeRoundEnd = (playerId: string) => dispatch({ type: 'ACK_ROUND_END', playerId });
  const resetGame = () => dispatch({ type: 'RESET_GAME' });

  const roundHost = state.players.find(p => p.id === state.currentHostId);
  const actingHost = roundHost?.isDisconnected
    ? state.players.find(p => !p.isDisconnected && !p.isBot && !p.isImposter)
    : roundHost;
  const amIGameHost = !!actingHost && actingHost.id === myPlayerId;

  return (
    <GameContext.Provider value={{
      state, isHost, isNetworkHost: isHost, connectionStatus, myPlayerId, amIGameHost, createGame, joinGame, reconnectGame, leaveGame, updateConfig, startGame, setTopic, submitClue, submitVote, submitImposterGuess, judgeImposterGuess, acknowledgeRoundEnd, resetGame, addBot, confirmPassDevice,
      finishRoleReveal, startVoting, confirmStarter, startImposterGuess, handlePlayerRecovery
    }}>
      {children}
    </GameContext.Provider>
  );
};

export const useGame = () => {
  const context = useContext(GameContext);
  if (!context) throw new Error("useGame must be used within a GameProvider");
  return context;
};
