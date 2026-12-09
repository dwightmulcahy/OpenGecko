// Structured learning-event log: a ring buffer, plus console output when debugging is on.
export interface LearningEvent { t: number; type: string; [k: string]: unknown }

export class LearningLog {
  private buf: LearningEvent[] = [];
  constructor(private size = 500, private sink: ((e: LearningEvent) => void) | null = null, private now = () => Date.now()) {}
  emit(type: string, data: Record<string, unknown> = {}): LearningEvent {
    const e = { t: this.now(), type, ...data };
    this.buf.push(e);
    if (this.buf.length > this.size) this.buf.splice(0, this.buf.length - this.size);
    this.sink?.(e);
    return e;
  }
  events(filter?: (e: LearningEvent) => boolean) { return filter ? this.buf.filter(filter) : this.buf.slice(); }
  clear() { this.buf = []; }
  setSink(sink: ((e: LearningEvent) => void) | null) { this.sink = sink; }
}

/** App-wide log used by the trainer integration and the #learning-debug panel. */
export const learningLog = new LearningLog();
