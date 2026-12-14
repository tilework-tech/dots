/** What the page knows about fullscreen support when it loads. */
export interface FullscreenEnv {
  /** The element Fullscreen API exists and is enabled (false on iPhone Safari). */
  supported: boolean;
  /** Launched from the home screen as a web app, with no browser chrome to hide. */
  standalone: boolean;
  /** The primary input is a touch screen (a phone or tablet). */
  touch: boolean;
  /** The player already dismissed the add-to-home-screen hint. */
  hintDismissed: boolean;
  /** The player left fullscreen earlier in this tab (before a reload), so taps should not force it. */
  exitedEarlier: boolean;
}

/**
 * When to go fullscreen. On a touch device that supports it, the first touch tap enters
 * fullscreen (browsers need a gesture). Once the player leaves fullscreen, taps stop
 * forcing it until they enter again with the button. An app launched from the home
 * screen already has no browser chrome, so taps never force it there. Without the API (iPhone Safari)
 * the button is hidden and a dismissible hint suggests adding the game to the home
 * screen instead, unless it already runs from there.
 */
export class FullscreenPolicy {
  private readonly env: FullscreenEnv;
  private userExited: boolean;
  private wasFullscreen = false;
  private hintDismissed: boolean;

  constructor(env: FullscreenEnv) {
    this.env = env;
    this.hintDismissed = env.hintDismissed;
    this.userExited = env.exitedEarlier;
  }

  /** Whether the player has left fullscreen and not asked for it again; worth remembering across reloads. */
  get optedOut(): boolean {
    return this.userExited;
  }

  get buttonVisible(): boolean {
    return this.env.supported;
  }

  get hintVisible(): boolean {
    return !this.env.supported && this.env.touch && !this.env.standalone && !this.hintDismissed;
  }

  /** Whether a tap with this pointer type should request fullscreen now. */
  shouldAutoEnter(pointerType: string, fullscreen: boolean): boolean {
    return this.env.supported && this.env.touch && !this.env.standalone && pointerType === 'touch' && !fullscreen && !this.userExited;
  }

  /** Record a fullscreen change; leaving fullscreen, by any route, counts as the player's choice. */
  changed(fullscreen: boolean): void {
    if (this.wasFullscreen && !fullscreen) this.userExited = true;
    this.wasFullscreen = fullscreen;
  }

  /** The button toggles; entering with it opts back in to automatic fullscreen. */
  pressButton(fullscreen: boolean): 'enter' | 'exit' {
    if (fullscreen) return 'exit';
    this.userExited = false;
    return 'enter';
  }

  dismissHint(): void {
    this.hintDismissed = true;
  }
}
