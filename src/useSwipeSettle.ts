import { useCallback, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from "react";

const threshold = 80;
const slop = 10;

type Swipe = {
  pointerId: number;
  x: number;
  y: number;
  started: number;
  peak: number;
};

export function useSwipeSettle(onSettle?: () => void) {
  const enabled = !!onSettle;
  const cue = useRef<HTMLSpanElement>(null);
  const active = useRef<Swipe | null>(null);
  const suppressClick = useRef(false);

  const cancel = useCallback(function cancel() {
    if (!active.current) return;
    active.current = null;
    window.removeEventListener("pointerdown", cancel, true);
    if (cue.current) {
      cue.current.style.width = "";
      cue.current.removeAttribute("data-armed");
    }
  }, []);
  useLayoutEffect(() => {
    if (!enabled) cancel();
    return cancel;
  }, [enabled, cancel]);

  function onPointerDownCapture(event: PointerEvent<HTMLAnchorElement>) {
    suppressClick.current = false;
    if (!enabled || event.pointerType !== "touch" || !event.isPrimary || event.button !== 0) return;
    active.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      started: event.timeStamp,
      peak: 0,
    };
    window.addEventListener("pointerdown", cancel, true);
  }

  function track(event: PointerEvent<HTMLAnchorElement>) {
    const swipe = active.current;
    if (!swipe || swipe.pointerId !== event.pointerId) return;
    const left = swipe.x - event.clientX;
    const vertical = Math.abs(swipe.y - event.clientY);
    if (!swipe.peak) {
      if (event.type === "pointerup" || event.timeStamp - swipe.started >= 500) return cancel();
      if (Math.max(Math.abs(left), vertical) < slop) return;
    }
    if (left < vertical * 2 || left < swipe.peak - slop) return cancel();
    suppressClick.current = true;
    swipe.peak = Math.max(swipe.peak, left);
    const armed = left >= threshold;
    if (event.type === "pointerup") {
      cancel();
      if (armed) onSettle?.();
    } else if (cue.current) {
      cue.current.style.width = `${Math.min(left, 120)}px`;
      cue.current.toggleAttribute("data-armed", armed);
    }
  }

  function onClickCapture(event: MouseEvent<HTMLAnchorElement>) {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  return {
    enabled,
    cue,
    linkProps: {
      "data-no-sidebar-swipe": enabled ? "" : undefined,
      onPointerDownCapture,
      onPointerMove: track,
      onPointerUp: track,
      onPointerCancel: cancel,
      onLostPointerCapture: cancel,
      onContextMenuCapture: cancel,
      onClickCapture,
      onKeyDownCapture: () => {
        suppressClick.current = false;
      },
    },
  };
}
