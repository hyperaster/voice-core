import { useEffect } from 'react';

let lockCount = 0;

export function useScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    lockCount += 1;
    if (lockCount === 1) {
      document.documentElement.classList.add('ef-scroll-lock');
    }
    return () => {
      lockCount = Math.max(0, lockCount - 1);
      if (lockCount === 0) {
        document.documentElement.classList.remove('ef-scroll-lock');
      }
    };
  }, [locked]);
}
