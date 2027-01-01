import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

const threshold = 80;
const slop = 10;

type Swipe = {
  pointerId: number;
  x: number;
  y: number;
  started: number;
  peak: number;
};

type Tray = "closed" | "revealed" | "choosing" | { kind: "dragging"; width: number };

export function useSwipeActions(enabled: boolean) {
  const [tray, setTray] = useState<Tray>("closed");
  const link = useRef<HTMLAnchorElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const active = useRef<Swipe | null>(null);
  const slideBack = useRef<Pick<Swipe, "pointerId" | "x" | "y"> | null>(null);
  const suppressClick = useRef(false);

  const cancel = useCallback(function cancel() {
    if (!active.current) return;
    active.current = null;
    window.removeEventListener("pointerdown", cancel, true);
    setTray("closed");
  }, []);
  useLayoutEffect(() => {
    if (!enabled) setTray("closed");
    return cancel;
  }, [enabled, cancel]);

  useLayoutEffect(() => {
    if (tray !== "revealed") return;
    function outside(event: globalThis.PointerEvent) {
      if (
        event.target instanceof Node &&
        !actions.current?.contains(event.target) &&
        !link.current?.contains(event.target)
      )
        setTray("closed");
    }
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") setTray("closed");
    }
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape);
    };
  }, [tray]);

  function onPointerDownCapture(event: PointerEvent<HTMLAnchorElement>) {
    if (!event.isPrimary) return;
    suppressClick.current = tray === "revealed";
    if (tray === "revealed") return setTray("closed");
    if (!enabled || tray !== "closed" || event.pointerType !== "touch" || event.button !== 0) return;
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
    if (event.type === "pointerup") {
      cancel();
      if (left >= threshold) setTray("revealed");
    } else {
      setTray({ kind: "dragging", width: left });
    }
  }

  function onClickCapture(event: MouseEvent<HTMLAnchorElement>) {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }

  const onOpenChange = useCallback((open: boolean) => {
    setTray((state) => (open ? "choosing" : state === "choosing" ? "revealed" : state));
  }, []);

  return {
    enabled,
    visible: enabled && tray !== "closed",
    close: () => setTray("closed"),
    onOpenChange,
    trayProps: {
      ref: actions,
      "data-no-sidebar-swipe": "",
      onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
        slideBack.current =
          tray === "revealed" && event.pointerType === "touch" && event.isPrimary
            ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY }
            : null;
      },
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        event.stopPropagation();
      },
      onPointerMoveCapture(event: PointerEvent<HTMLDivElement>) {
        const start = slideBack.current;
        if (!start || start.pointerId !== event.pointerId || tray !== "revealed") return;
        const right = event.clientX - start.x;
        if (right >= slop && right >= Math.abs(event.clientY - start.y) * 2) setTray("closed");
      },
      inert: typeof tray === "object",
      style: typeof tray === "object" ? { maxWidth: tray.width } : undefined,
    },
    linkProps: {
      ref: link,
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
