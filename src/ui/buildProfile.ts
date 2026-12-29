/// <reference types="vite/client" />

export const signalTrialBuild = import.meta.env.MODE === 'signals44';
const requested = signalTrialBuild ? new URLSearchParams(window.location.search).get('case') : null;
export const trialCase = requested === 'manual' || requested === 'reverse' || requested === 'blocked'
  ? requested : undefined;
const namespace = trialCase ? 'signals44_' + trialCase : 'signals44';
export const sessionDatabase = signalTrialBuild ? 'yardmaster_' + namespace + '_v1' : 'yardmaster_saves_v1';
export const localKey = (key: string) => signalTrialBuild ? namespace + ':' + key : key;
