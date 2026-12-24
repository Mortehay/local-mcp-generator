/** Where the character is heading on screen: west moves and looks left. */
export const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
export type Direction = (typeof DIRECTIONS)[number];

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

export const SPRITE_ACTIONS = ["move", "run", "close-attack", "do-something"] as const;
export type SpriteAction = (typeof SPRITE_ACTIONS)[number];

interface ActionText {
  title: string;
  loop: boolean;
  /** Milliseconds per frame. Loops take their pace from the clip, times this factor. */
  pace: number;
  does: string;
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
  "do-something": { title: "Do something", loop: false, pace: 130, does: "" },
};

const SCENE = "The character stays in the same place in the frame. Static camera, locked-off shot, plain grey studio background, even lighting.";

const sentence = (s: string) => s.trim().replace(/[.\s]+$/, "");

export function viewPrompt(direction: Direction): string {
  const d = DIRECTION_TEXT[direction];
  return `<sks> ${d.camera} elevated shot medium shot. ${d.view}`;
}

export const FRONT_PROMPT =
  "<sks> front view eye-level shot medium shot. The character faces the camera directly, head and body straight to the viewer, symmetrical stance, feet side by side.";

export function clipPrompt(who: string, action: SpriteAction, direction: Direction, detail?: string): string {
  const d = DIRECTION_TEXT[direction], a = ACTION_TEXT[action];
  const does = action === "do-something" ? sentence(detail ?? "") : a.does;
  const extra = action !== "do-something" && detail ? ` ${sentence(detail)}.` : "";
  const hold = a.loop
    ? "The body keeps exactly the same angle in every frame and never rotates."
    : "The feet stay in place, and the character ends facing the same way as at the start.";
  return `${d.from}: ${sentence(who)} ${does}, facing ${d.heading}. ${d.face}${extra} ${hold} ${SCENE}`;
}
