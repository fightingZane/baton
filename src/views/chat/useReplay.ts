import { useEffect, useState } from 'react';
import type { TaskEvent } from '../../store/activity';

export function useReplay(events: TaskEvent[]) {
  const [step, setStep] = useState<{ count: number; thinking: boolean } | null>(null);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    if (!step) return;
    const last = events[step.count - 1];
    const delay = step.thinking && last?.t === 'msg' ? 450 + last.think * 60 : 650;
    const timer = window.setTimeout(() => {
      if (step.thinking) {
        setStep({ ...step, thinking: false });
        return;
      }
      const next = events[step.count];
      setStep(next ? { count: step.count + 1, thinking: next.t === 'msg' && !next.running } : null);
    }, delay / speed);
    return () => window.clearTimeout(timer);
  }, [events, speed, step]);

  return {
    events: step ? events.slice(0, step.count) : events,
    replaying: step !== null,
    thinking: step?.thinking ?? false,
    speed,
    cycleSpeed: () => setSpeed((value) => value === 4 ? 1 : value * 2),
    toggle: () => setStep((value) => value ? null : { count: 0, thinking: false }),
    stop: () => setStep(null),
  };
}
