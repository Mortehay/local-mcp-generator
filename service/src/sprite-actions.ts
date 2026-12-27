/** Where the character is heading on screen: west moves and looks left. */
export const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Direction = (typeof DIRECTIONS)[number];

/** The same heading seen in a mirror. */
export const MIRRORED: Partial<Record<Direction, Direction>> = { NE: "NW", E: "W", SE: "SW", SW: "SE", W: "E", NW: "NE" };

interface DirectionText {
  /** The angle add-on names the camera's side, not the character's heading. */
  camera: string;
  /** Extra wording for the still view. */
  view: string;
  from: string;
  heading: string;
  /** Said for every frame: without it the video model turns the body halfway. */
  face: string;
}

const side = (to: "left" | "right"): DirectionText => ({
  camera: to === "left" ? "right side view" : "left side view",
  view: `Strict side profile: the whole body, feet, chest and face point to the ${to} edge of the picture, only one eye visible.`,
  from: "Strict side view", heading: `to the ${to}`,
  face: `The face is in profile, pointing to the ${to} edge of the picture in every frame.`,
});
const frontQuarter = (to: "left" | "right"): DirectionText => ({
  camera: to === "left" ? "front-right quarter view" : "front-left quarter view",
  view: `The body, feet and face point to the lower ${to}.`,
  from: "Three-quarter view from the front", heading: `towards the viewer and to the lower ${to}`,
  face: `The face and chest point to the lower ${to} in every frame.`,
});
const backQuarter = (to: "left" | "right"): DirectionText => ({
  camera: to === "left" ? "back-right quarter view" : "back-left quarter view",
  view: `Seen from behind: the body and feet point to the upper ${to}, the nose to the ${to} edge of the picture.`,
  from: "Three-quarter view from behind", heading: `away to the upper ${to}`,
  face: `The nose points to the ${to} edge of the picture in every frame, and the back is always partly visible on the ${to === "left" ? "right" : "left"} side.`,
});

export const DIRECTION_TEXT: Record<Direction, DirectionText> = {
  N: {
    camera: "back view", view: "Seen from directly behind: only the back and the back of the head are visible.",
    from: "View from directly behind", heading: "straight away from the viewer",
    face: "Only the back and the back of the head are visible in every frame; the face is never shown.",
  },
  NE: backQuarter("right"), E: side("right"), SE: frontQuarter("right"),
  S: {
    camera: "front view", view: "The character faces the camera directly, head and body straight to the viewer.",
    from: "Front view", heading: "straight towards the viewer",
    face: "The face and chest point straight at the viewer in every frame.",
  },
  SW: frontQuarter("left"), W: side("left"), NW: backQuarter("left"),
};

export const SPRITE_ACTIONS = [
  "move", "run", "close-attack", "distant-attack", "spell", "buff", "crouch", "roll", "jump", "double-jump",
  "use", "open", "close", "ladder-up", "ladder-down", "idle", "damage", "death", "do-something",
] as const;
export type SpriteAction = (typeof SPRITE_ACTIONS)[number];

/** A row of a set's grid: an action, or do-something with a label, which has cells and a sheet of its own. */
export type CellKey = SpriteAction | `do-something.${string}`;

/** What was asked for: an action, and for do-something its label and how it ends. */
export interface ActionChoice { action: SpriteAction; label?: string; loop?: boolean; stays?: boolean }

export const cellKey = (c: Pick<ActionChoice, "action" | "label">): CellKey => (c.label ? `do-something.${c.label}` : c.action);

export interface ActionText {
  title: string;
  loop: boolean;
  /** Milliseconds per frame. Loops take their pace from the clip, times this factor. */
  pace: number;
  does: string;
  /** The clip starts and ends on the same picture and moves too little to find a repeat in it, so all of it is the loop. */
  wholeClip?: true;
  /** Ends in a new pose and stays there, instead of going back to the first picture. */
  stays?: true;
  /** The whole body turns over or leaves its stance, so the wording doesn't pin the face and feet down. */
  free?: true;
  /** Made by playing the same direction of this action backwards; nothing is generated. */
  reverseOf?: SpriteAction;
  /** A still drawn from the view first, for a clip that can't start from standing. */
  pose?: string;
}

export const ACTION_TEXT: Record<SpriteAction, ActionText> = {
  "move": {
    title: "Move", loop: true, pace: 1,
    does: "walks in place on the spot in a smooth, looping walk cycle: the legs step alternately in full strides and the arms swing",
  },
  "run": {
    title: "Run", loop: true, pace: 0.7,
    does: "sprints in place at full speed in a smooth, looping run cycle: the body leans far forward, the knees lift high, both feet leave the ground between steps, the bent arms pump",
  },
  "close-attack": {
    title: "Close attack", loop: false, pace: 110,
    does: "winds up and strikes hard straight ahead in one powerful blow, then returns to the starting stance",
  },
  "distant-attack": {
    title: "Distant attack", loop: false, pace: 110,
    does: "leans back, draws one arm far behind the head and throws hard at a distant target straight ahead, the arm whipping forward and following through, then returns to the starting stance",
  },
  "spell": {
    title: "Spell casting", loop: false, pace: 130,
    does: "casts a spell: gathers both hands close to the chest, crouching slightly, then thrusts the open palm forward at arm's length and holds it for a moment, then returns to the starting stance",
  },
  "buff": {
    title: "Buff casting", loop: false, pace: 140,
    does: "gathers inner strength: bows the head and clenches both fists at the chest, then throws the chest out and raises both fists high above the head in a roar of power, then returns to the starting stance",
  },
  "crouch": {
    title: "Crouch", loop: false, pace: 90, stays: true,
    does: "bends both knees deeply and sinks down into a low crouch on both feet, then stays crouched low and still",
  },
  "roll": {
    title: "Roll", loop: false, pace: 80, free: true,
    does: "ducks down, tucks the head in and does one quick forward somersault over the ground, curled up like a ball, then springs back up to the starting stance",
  },
  "jump": {
    title: "Jump", loop: false, pace: 100, free: true,
    does: "bends the knees and jumps straight up, both feet clearly off the ground with the knees pulled up, then lands on both feet with bent knees and returns to the starting stance",
  },
  "double-jump": {
    title: "Double jump", loop: false, pace: 100, free: true,
    does: "leaps high into the air, curls up into a tight ball and spins one full backflip in the air, heels over head, then unfolds, lands on both feet and returns to the starting stance",
  },
  "use": {
    title: "Use", loop: false, pace: 130,
    does: "stretches the empty hand far out in front at waist height, fingers spread, turns the wrist as if turning a small wheel, then takes the empty hand back; the other arm hangs still at the side the whole time",
  },
  "open": {
    title: "Open", loop: false, pace: 120, stays: true,
    does: "stretches the empty hand far out in front at waist height, closes the fingers as if around a door handle, and pulls the fist back hard to the hip while leaning backwards, then stays in that pose; the other arm hangs still at the side the whole time",
  },
  "close": { title: "Close", loop: false, pace: 120, reverseOf: "open", does: "" },
  "ladder-up": {
    title: "Ladder up", loop: true, pace: 1,
    pose: "The same character is climbing up: both arms reach up in front of the body, one hand gripping higher than the other, one knee raised high and the other leg stretched down.",
    does: "climbs steadily upwards on the spot in a smooth, looping climbing cycle: the hands reach up and pull down in turn, the knees rise and push down in turn",
  },
  "ladder-down": { title: "Ladder down", loop: true, pace: 1, reverseOf: "ladder-up", does: "" },
  "idle": {
    title: "Idle", loop: true, pace: 1, wholeClip: true,
    does: "stands on the spot and breathes calmly: the chest and shoulders slowly rise and sink, the body sways very slightly, the feet never move",
  },
  "damage": {
    title: "Damage", loop: false, pace: 90,
    does: "is hit hard from the front: the head and upper body jerk backwards, the shoulders hunch in pain, then returns to the starting stance",
  },
  "death": {
    title: "Death", loop: false, pace: 120, stays: true, free: true,
    does: "is struck down: the knees give way, the body collapses and falls over to the ground, then lies flat on the ground, completely still, and does not get up",
  },
  "do-something": { title: "Do something", loop: false, pace: 130, does: "" },
};

/** An action's text; do-something loops or stays in its last pose when asked to. */
export function actionText({ action, loop, stays }: ActionChoice): ActionText {
  const a = ACTION_TEXT[action];
  if (loop) return { ...a, loop: true, pace: 1 };
  return stays ? { ...a, stays: true } : a;
}

export const actionTitle = (c: Pick<ActionChoice, "action" | "label">): string => ACTION_TEXT[c.action].title + (c.label ? `: ${c.label}` : "");

const SCENE = "The character stays in the same place in the frame. Static camera, locked-off shot, plain grey studio background, even lighting.";

const sentence = (s: string) => s.trim().replace(/[.\s]+$/, "");

export function viewPrompt(direction: Direction): string {
  const d = DIRECTION_TEXT[direction];
  return `<sks> ${d.camera} elevated shot medium shot. ${d.view}`;
}

/** How high the camera stands over a vehicle, in the angle add-on's own words; it knows no exact degrees. */
export const CAMERA_TILTS = ["eye-level", "elevated", "high-angle"] as const;
export type CameraTilt = (typeof CAMERA_TILTS)[number];

const VEHICLE_HEADING: Record<Direction, string> = {
  N: "Seen from directly behind: the front of the vehicle points straight away from the viewer, only its back end is visible.",
  NE: "Seen from behind: the front of the vehicle points away to the upper right corner of the picture, its back end is nearest.",
  E: "Strict side view: the front of the vehicle points to the right edge of the picture.",
  SE: "The front of the vehicle points to the lower right corner of the picture.",
  S: "The front of the vehicle points straight at the viewer.",
  SW: "The front of the vehicle points to the lower left corner of the picture.",
  W: "Strict side view: the front of the vehicle points to the left edge of the picture.",
  NW: "Seen from behind: the front of the vehicle points away to the upper left corner of the picture, its back end is nearest.",
};

/** Turns the source picture itself: a front view drawn in between loses the parts it doesn't show. */
export function vehiclePrompt(direction: Direction, tilt: CameraTilt): string {
  return `<sks> ${DIRECTION_TEXT[direction].camera} ${tilt} shot medium shot. ` +
    "The same machine, unchanged: every part in the same place and joined as before, the same number of wheels, all wheels level on the ground. " +
    `${VEHICLE_HEADING[direction]} Plain light grey background, no ground, no shadow.`;
}

export const FRONT_PROMPT =
  "<sks> front view eye-level shot medium shot. The character faces the camera directly, head and body straight to the viewer, symmetrical stance, feet side by side.";

export function clipPrompt(who: string, choice: ActionChoice, direction: Direction, detail?: string): string {
  const { action } = choice, d = DIRECTION_TEXT[direction], a = actionText(choice);
  const does = action === "do-something" ? sentence(detail ?? "") : a.does;
  const extra = action !== "do-something" && detail ? ` ${sentence(detail)}.` : "";
  const hold = a.free ? "The camera angle on the character never changes."
    : a.stays ? "The feet stay in place, and the body keeps facing the same way."
    : a.loop ? "The body keeps exactly the same angle in every frame and never rotates."
    : "The feet stay in place, and the character ends facing the same way as at the start.";
  return `${d.from}: ${sentence(who)} ${does}, facing ${d.heading}. ${a.free ? "" : `${d.face} `}${extra ? `${extra.trim()} ` : ""}${hold} ${SCENE}`;
}

/** Turns a standing view into the pose a clip starts from. The gear the action needs isn't drawn; the game has its own. */
export function posePrompt(action: SpriteAction, direction: Direction, detail?: string): string {
  return [ACTION_TEXT[action].pose, `Same camera angle, same size, same clothes and colours, facing ${DIRECTION_TEXT[direction].heading}. Plain grey background with nothing else in it.`, detail?.trim()].filter(Boolean).join(" ");
}
