/** Match eligibility is explicit so online mission definitions cannot opt in. */
export interface CampaignSpeedMatch {
  modeId: string;
  online: boolean;
}

/**
 * Campaign presentation clock. Scale only incoming wall time before `planSteps`;
 * keep its accumulator and the simulation's fixed dt unchanged. Speed is neither
 * match state nor replay data: the same number of ticks produces the same battle.
 */
export class CampaignSpeedController {
  private active = false;
  private rate: 1 | 2 = 1;

  get enabled(): boolean { return this.active; }
  get speed(): 1 | 2 { return this.rate; }

  /** New missions always start at 1x, including retries and Next mission. */
  start(match: CampaignSpeedMatch): void {
    this.active = match.modeId === 'mission' && !match.online;
    this.rate = 1;
  }

  toggle(): void {
    if (this.active) this.rate = this.rate === 1 ? 2 : 1;
  }

  /** Results and quit both retire the control before the field changes. */
  finish(): void {
    this.active = false;
    this.rate = 1;
  }

  frameDelta(seconds: number): number { return seconds * this.rate; }
}
