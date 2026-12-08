import { useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { cn } from "@/lib/utils";
import { MAX_LIST_WIDTH as MAX_WIDTH, MIN_LIST_WIDTH as MIN_WIDTH } from "@/lib/listWidths";

const KEY_STEP = 16;

export function ResizableListPane({
  as: Pane = "div",
  paneRef,
  "data-tour": tourId,
  label,
  className,
  enabled = true,
  reservedWidth = 300,
  width,
  onResize,
  children,
}: {
  as?: "aside" | "div";
  paneRef?: Ref<HTMLElement>;
  "data-tour"?: string;
  label: string;
  className: string;
  enabled?: boolean;
  reservedWidth?: number;
  width: number | null;
  onResize: (width: number) => void;
  children: ReactNode;
}) {
  const id = useId();
  const pane = useRef<HTMLElement | null>(null);
  const drag = useRef<{ pointer: number; startX: number; startWidth: number } | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [actualWidth, setActualWidth] = useState(MIN_WIDTH);
  const [availableWidth, setAvailableWidth] = useState(0);

  useLayoutEffect(() => {
    const element = pane.current;
    const parent = element?.parentElement;
    if (!enabled || !element || !parent) return;
    const measure = () => {
      setActualWidth(element.offsetWidth);
      setAvailableWidth(parent.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [enabled]);

  const maxWidth = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, availableWidth - reservedWidth));
  const canResize = enabled && maxWidth > MIN_WIDTH;
  const bound = (value: number) => Math.max(MIN_WIDTH, Math.min(maxWidth, Math.round(value)));
  const cancelDrag = () => {
    drag.current = null;
    setDragWidth(null);
  };

  useLayoutEffect(() => {
    if (!canResize && drag.current) {
      drag.current = null;
      setDragWidth(null);
    }
  }, [canResize]);

  return (
    <Pane
      ref={(element) => {
        pane.current = element;
        if (typeof paneRef === "function") paneRef(element);
        else if (paneRef) paneRef.current = element;
      }}
      id={id}
      data-tour={tourId}
      className={cn("relative", className)}
      style={enabled ? {
        width: dragWidth ?? width ?? undefined,
        maxWidth: `max(${MIN_WIDTH}px, min(${MAX_WIDTH}px, calc(100% - ${reservedWidth}px)))`,
      } : undefined}
    >
      {children}
      {canResize && (
        <div
          role="separator"
          tabIndex={0}
          aria-label={label}
          aria-orientation="vertical"
          aria-controls={id}
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={maxWidth}
          aria-valuenow={bound(actualWidth)}
          aria-valuetext={`${actualWidth} pixels`}
          data-dragging={dragWidth !== null || undefined}
          className="group absolute inset-y-0 -right-2 z-20 grid w-3 touch-none cursor-col-resize select-none place-items-center focus-visible:outline-none"
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || drag.current) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            const startWidth = pane.current?.offsetWidth ?? actualWidth;
            drag.current = { pointer: event.pointerId, startX: event.clientX, startWidth };
            setDragWidth(startWidth);
          }}
          onPointerMove={(event) => {
            const active = drag.current;
            if (active?.pointer !== event.pointerId) return;
            setDragWidth(bound(active.startWidth + event.clientX - active.startX));
          }}
          onPointerUp={(event) => {
            const active = drag.current;
            if (active?.pointer !== event.pointerId) return;
            const next = bound(active.startWidth + event.clientX - active.startX);
            cancelDrag();
            if (next !== active.startWidth) onResize(next);
          }}
          onPointerCancel={(event) => {
            if (drag.current?.pointer === event.pointerId) cancelDrag();
          }}
          onLostPointerCapture={(event) => {
            if (drag.current?.pointer === event.pointerId) cancelDrag();
          }}
          onKeyDown={(event) => {
            const current = pane.current?.offsetWidth ?? actualWidth;
            let next: number;
            switch (event.key) {
              case "ArrowLeft": next = bound(current - KEY_STEP); break;
              case "ArrowRight": next = bound(current + KEY_STEP); break;
              case "Home": next = MIN_WIDTH; break;
              case "End": next = maxWidth; break;
              default: return;
            }
            event.preventDefault();
            if (!drag.current && next !== current) onResize(next);
          }}
        >
          <span aria-hidden="true" className="h-8 w-1 rounded-full bg-muted-foreground/50 group-hover:bg-primary group-focus-visible:bg-primary group-data-[dragging]:bg-primary" />
        </div>
      )}
    </Pane>
  );
}
