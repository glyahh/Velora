const AXIS_COUNT = 10;
const CALIBRATION_SCENES = 3;
const HOLDOUT_SCENES = 2;
const SCENE_COUNT = CALIBRATION_SCENES + HOLDOUT_SCENES;
const CALIBRATION_COUNT = AXIS_COUNT * CALIBRATION_SCENES;
const TRIAL_COUNT = AXIS_COUNT * SCENE_COUNT;
const choices = ["left", "right", "tie", "neither", "skip"] as const;

type Choice = (typeof choices)[number];

type Trial = {
  readonly axis: number;
  readonly scene: number;
  readonly leftPositive: boolean;
};

export type Session = {
  readonly version: 1;
  readonly trials: readonly Trial[];
  readonly answers: readonly Choice[];
};

type SessionResult = {
  preferences: { axis: number; positive: boolean }[];
  predicted: number;
  correct: number;
  decisive: number;
};

function shuffle<T>(items: T[]): T[] {
  for (let index = items.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [items[index], items[other]] = [items[other], items[index]];
  }
  return items;
}

export function newSession(): Session {
  const axes = shuffle(Array.from({ length: AXIS_COUNT }, (_, axis) => axis));
  const calibration: Trial[] = [];
  const holdouts: Trial[] = [];

  for (const [position, axis] of axes.entries()) {
    const majorityLeft = position < AXIS_COUNT / 2;
    const calibrationSides = shuffle([majorityLeft, majorityLeft, !majorityLeft]);
    const holdoutSides = shuffle([true, false]);

    for (const [scene, leftPositive] of calibrationSides.entries()) {
      calibration.push({ axis, scene, leftPositive });
    }
    for (const [scene, leftPositive] of holdoutSides.entries()) {
      holdouts.push({ axis, scene: scene + CALIBRATION_SCENES, leftPositive });
    }
  }

  return { version: 1, trials: [...shuffle(calibration), ...shuffle(holdouts)], answers: [] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTrial(value: unknown): value is Trial {
  if (!isRecord(value)) return false;

  const { axis, scene, leftPositive } = value;
  return typeof axis === "number" && Number.isInteger(axis) && axis >= 0 && axis < AXIS_COUNT
    && typeof scene === "number" && Number.isInteger(scene) && scene >= 0 && scene < SCENE_COUNT
    && typeof leftPositive === "boolean";
}

function isChoice(value: unknown): value is Choice {
  return choices.some((choice) => choice === value);
}

export function parseSession(value: unknown): Session | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (!Array.isArray(value.trials) || value.trials.length !== TRIAL_COUNT) return null;
  if (!Array.isArray(value.answers) || value.answers.length > TRIAL_COUNT) return null;

  const answers: unknown[] = Array.from(value.answers);
  if (!answers.every(isChoice)) return null;

  const trials: Trial[] = [];
  const visited = new Set<number>();
  const calibrationLeft = Array<number>(AXIS_COUNT).fill(0);
  const holdoutLeft = Array<number>(AXIS_COUNT).fill(0);

  for (const [index, trial] of value.trials.entries()) {
    if (!isTrial(trial)) return null;

    const { axis, scene, leftPositive } = trial;
    const calibration = scene < CALIBRATION_SCENES;
    const position = axis * SCENE_COUNT + scene;
    if (calibration !== (index < CALIBRATION_COUNT) || visited.has(position)) return null;

    visited.add(position);
    trials.push({ axis, scene, leftPositive });
    if (leftPositive) {
      const sideCounts = calibration ? calibrationLeft : holdoutLeft;
      sideCounts[axis]++;
    }
  }

  if (!calibrationLeft.every((count) => count === 1 || count === 2)) return null;
  if (calibrationLeft.reduce((total, count) => total + count, 0) !== CALIBRATION_COUNT / 2) return null;
  if (!holdoutLeft.every((count) => count === 1)) return null;

  return { version: 1, trials, answers };
}

export function count(session: Session): number {
  return session.answers.length;
}

export function current(session: Session): Trial | null {
  return session.trials[count(session)] ?? null;
}

export function answer(session: Session, choice: Choice): Session {
  if (current(session) === null) return session;
  return { ...session, answers: [...session.answers, choice] };
}

function direction(trial: Trial, choice: Choice): boolean | undefined {
  if (choice === "left") return trial.leftPositive;
  if (choice === "right") return !trial.leftPositive;
  return undefined;
}

export function result(session: Session): SessionResult {
  const preferences: SessionResult["preferences"] = [];
  let predicted = 0;
  let correct = 0;
  let decisive = 0;
  if (count(session) < CALIBRATION_COUNT) return { preferences, predicted, correct, decisive };

  // The calibration prefix is fixed at the start of the holdout phase.
  const votes = Array<number>(AXIS_COUNT).fill(0);
  for (let index = 0; index < CALIBRATION_COUNT; index++) {
    const trial = session.trials[index];
    const positive = direction(trial, session.answers[index]);
    if (positive !== undefined) votes[trial.axis] += positive ? 1 : -1;
  }

  // Two agreeing choices and no opposing choice are required across three scenes.
  const predictions = new Map<number, boolean>();
  for (const [axis, vote] of votes.entries()) {
    if (Math.abs(vote) < 2) continue;
    const positive = vote > 0;
    predictions.set(axis, positive);
    preferences.push({ axis, positive });
  }

  for (let index = CALIBRATION_COUNT; index < count(session); index++) {
    const trial = session.trials[index];
    const positive = direction(trial, session.answers[index]);
    if (positive === undefined) continue;
    decisive++;
    const prediction = predictions.get(trial.axis);
    if (prediction === undefined) continue;
    predicted++;
    if (prediction === positive) correct++;
  }

  return { preferences, predicted, correct, decisive };
}
