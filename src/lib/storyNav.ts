/**
 * The story's navigation state and its reducer.
 *
 * Pure on purpose: every transition is a function of the previous state and an
 * action, so the next/prev/clamp/pause rules live in one place and are tested
 * without a DOM. `revision` increments on every navigation (including going
 * back from the first card) so the UI can key the active card on it and
 * remount to replay its animations.
 */

export interface StoryNavState {
  readonly index: number;
  readonly count: number;
  readonly revision: number;
  readonly paused: boolean;
  /** The direction of the last navigation: 1 = forward, -1 = backward. */
  readonly direction: 1 | -1;
}

export const initialStoryNav = (count: number): StoryNavState => ({
  index: 0,
  count: Math.max(1, count),
  revision: 0,
  paused: false,
  direction: 1,
});

export type StoryNavAction =
  | { readonly type: "next" }
  | { readonly type: "prev" }
  | { readonly type: "togglePause" }
  | { readonly type: "pause" }
  | { readonly type: "resume" }
  | { readonly type: "replay" }
  | { readonly type: "setCount"; readonly count: number };

/** Clamps an index into `[0, count)`. */
export const clampIndex = (index: number, count: number): number =>
  Math.max(0, Math.min(index, Math.max(1, count) - 1));

export function storyNavReducer(
  state: StoryNavState,
  action: StoryNavAction,
): StoryNavState {
  switch (action.type) {
    case "next": {
      // The last card (the summary) never auto-advances and has no "next".
      if (state.count <= 1 || state.index >= state.count - 1) return state;

      return {
        ...state,
        index: state.index + 1,
        revision: state.revision + 1,
        direction: 1,
      };
    }

    case "prev": {
      if (state.count <= 1) return state;

      // Going back on the first card stays put but restarts it.
      return {
        ...state,
        index: clampIndex(state.index - 1, state.count),
        revision: state.revision + 1,
        direction: -1,
      };
    }

    case "togglePause":
      return { ...state, paused: !state.paused };

    case "pause":
      return state.paused ? state : { ...state, paused: true };

    case "resume":
      return state.paused ? { ...state, paused: false } : state;

    case "replay":
      return { ...state, index: 0, revision: state.revision + 1, direction: 1 };

    case "setCount":
      return {
        ...state,
        count: Math.max(1, action.count),
        index: 0,
        revision: state.revision + 1,
      };
  }
}
