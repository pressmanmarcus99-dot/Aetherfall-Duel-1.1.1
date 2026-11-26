import type { Action, InputFrame, InputSource } from './actions';

/**
 * On-screen controls for phones/tablets/touch Chromebooks: left virtual stick (push far = sprint),
 * drag anywhere else to look, buttons on the right. Same InputFrame as keyboard/mouse, plus `analog`.
 * Evade = stick direction + Evade button (flips, sidesteps); attack + stick direction = directional attacks.
 */
const BUTTONS: { a: Action; label: string; cls: string; hold?: boolean }[] = [
  { a: 'light', label: 'Light', cls: 'b-light' }, { a: 'heavy', label: 'Heavy', cls: 'b-heavy' }, { a: 'block', label: 'Block', cls: 'b-block', hold: true },
  { a: 'dodge', label: 'Evade', cls: 'b-dodge' }, { a: 'special', label: 'Special', cls: 'b-special' }, { a: 'jump', label: 'Jump', cls: 'b-jump' },
  { a: 'crouch', label: 'Duck', cls: 'b-crouch', hold: true }, { a: 'lockon', label: 'Lock', cls: 'b-lock' }, { a: 'nextTarget', label: 'Target', cls: 'b-next' }, { a: 'switchToggle', label: 'Swap', cls: 'b-swap' }, { a: 'buildWall', label: 'Wall', cls: 'b-build' }, { a: 'buildFloor', label: 'Floor', cls: 'b-bfloor' }, { a: 'buildRamp', label: 'Ramp', cls: 'b-bramp' }, { a: 'place', label: 'Place', cls: 'b-place' }, { a: 'interact', label: 'Open', cls: 'b-open' }, { a: 'useItem', label: 'Item', cls: 'b-item' }, { a: 'emote', label: 'Emote', cls: 'b-emote' },
];

export class TouchInput implements InputSource {
  readonly el: HTMLElement; sensitivity = 1; onPause: (() => void) | null = null;
  private held = new Set<Action>(); private pressed = new Set<Action>(); private ax = 0; private ay = 0; private lookX = 0; private lookY = 0;
  private stickId = -1; private lookId = -1; private cx = 0; private cy = 0; private lx = 0; private ly = 0;
  private knob: HTMLElement; private base: HTMLElement; private R = 56;

  constructor(host: HTMLElement) {
    const el = this.el = document.createElement('div'); el.className = 'touch hidden';
    el.innerHTML = `<div class="stick-base"><div class="stick-knob"></div></div>` + BUTTONS.map(b => `<button class="tb ${b.cls}" data-a="${b.a}">${b.label}</button>`).join('') + `<button class="tb b-pause" data-pause="1">❚❚</button>`;
    host.appendChild(el); this.base = el.querySelector('.stick-base') as HTMLElement; this.knob = el.querySelector('.stick-knob') as HTMLElement;
    const on = (t: EventTarget, ty: string, fn: (e: PointerEvent) => void) => t.addEventListener(ty, fn as EventListener, { passive: false });
    for (const b of Array.from(el.querySelectorAll('button'))) {
      const btn = b as HTMLElement, a = btn.dataset.a as Action | undefined;
      on(btn, 'pointerdown', e => { e.preventDefault(); e.stopPropagation(); btn.setPointerCapture?.(e.pointerId); btn.classList.add('down'); if (btn.dataset.pause) { this.onPause?.(); return; } if (a) { this.held.add(a); this.pressed.add(a); } });
      const up = (e: PointerEvent) => { e.preventDefault(); btn.classList.remove('down'); if (a) this.held.delete(a); };
      on(btn, 'pointerup', up); on(btn, 'pointercancel', up);
    }
    // stick (left half) and look (rest) share one full-screen capture layer behind the buttons
    on(el, 'pointerdown', e => {
      if ((e.target as HTMLElement).closest('button')) return; e.preventDefault();
      if (e.clientX < window.innerWidth * 0.4 && this.stickId < 0) {
        this.stickId = e.pointerId; this.cx = e.clientX; this.cy = e.clientY; this.base.style.display = 'block'; this.base.style.left = this.cx + 'px'; this.base.style.top = this.cy + 'px'; this.knob.style.transform = 'translate(0,0)';
      } else if (this.lookId < 0) { this.lookId = e.pointerId; this.lx = e.clientX; this.ly = e.clientY; }
      el.setPointerCapture?.(e.pointerId);
    });
    on(el, 'pointermove', e => {
      if (e.pointerId === this.stickId) {
        let dx = e.clientX - this.cx, dy = e.clientY - this.cy; const l = Math.hypot(dx, dy);
        if (l > this.R) { dx *= this.R / l; dy *= this.R / l; }
        this.knob.style.transform = `translate(${dx}px,${dy}px)`; this.ax = dx / this.R; this.ay = -dy / this.R;
        if (Math.hypot(this.ax, this.ay) > 0.92) this.held.add('sprint'); else this.held.delete('sprint');
      } else if (e.pointerId === this.lookId) { this.lookX += (e.clientX - this.lx) * 0.006 * this.sensitivity; this.lookY += (e.clientY - this.ly) * 0.005 * this.sensitivity; this.lx = e.clientX; this.ly = e.clientY; }
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.stickId) { this.stickId = -1; this.ax = 0; this.ay = 0; this.held.delete('sprint'); this.base.style.display = 'none'; }
      if (e.pointerId === this.lookId) this.lookId = -1;
    };
    on(el, 'pointerup', end); on(el, 'pointercancel', end);
    on(el, 'contextmenu', e => e.preventDefault());
  }
  setVisible(v: boolean) { this.el.classList.toggle('hidden', !v); if (!v) { this.held.clear(); this.pressed.clear(); this.ax = this.ay = 0; } }
  poll(_dt: number): InputFrame & { analog: { x: number; y: number } | null } {
    const f = { held: new Set(this.held), pressed: new Set(this.pressed), lookDX: this.lookX, lookDY: this.lookY, analog: this.stickId >= 0 ? { x: this.ax, y: this.ay } : null };
    this.pressed.clear(); this.lookX = 0; this.lookY = 0; return f;
  }
  dispose() { this.el.remove(); }
}
