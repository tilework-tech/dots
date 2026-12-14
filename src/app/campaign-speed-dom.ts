import type { CampaignSpeedController } from './campaign-speed';

/** Mounted separately from the HUD binder so campaign controls never enter online play. */
export interface CampaignSpeedControl {
  /** Reflect lifecycle changes after the controller starts or finishes a match. */
  update(): void;
  /** Remove the control on teardown or resolution. */
  remove(): void;
}

/** A compact, touch-sized control below the top bar, clear of the mission objective strip. */
export function mountCampaignSpeedControl(root: HTMLElement, speed: CampaignSpeedController): CampaignSpeedControl {
  root.querySelector('.campaign-speed')?.remove();
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'campaign-speed hud-control';
  button.setAttribute('aria-label', 'Play at double speed');
  const label = document.createElement('span');
  label.className = 'campaign-speed-label';
  label.textContent = 'Speed';
  const value = document.createElement('span');
  value.className = 'campaign-speed-value';
  button.append(label, value);
  root.appendChild(button);

  const update = (): void => {
    button.hidden = !speed.enabled;
    button.disabled = !speed.enabled;
    value.textContent = `${speed.speed}×`;
    button.setAttribute('aria-pressed', String(speed.speed === 2));
    button.title = `Switch to ${speed.speed === 1 ? 2 : 1}× speed`;
  };
  const toggle = (): void => {
    speed.toggle();
    update();
  };
  button.addEventListener('click', toggle);
  update();
  return {
    update,
    remove: () => {
      button.removeEventListener('click', toggle);
      button.remove();
    },
  };
}
