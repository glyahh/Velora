import { Check, ChevronDown } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

interface StudioSelectProps<T extends string> {
  value: T;
  options: readonly { value: T; label: string }[];
  ariaLabel: string;
  prefix?: React.ReactNode;
  variant?: "bordered" | "plain";
  align?: "left" | "right";
  onChange: (value: T) => void;
}

export function StudioSelect<T extends string>({
  value,
  options,
  ariaLabel,
  prefix,
  variant = "bordered",
  align = "left",
  onChange,
}: StudioSelectProps<T>) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  const selected = options.find((opt) => opt.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    window.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="studio-dropdown">
      <motion.button
        ref={trigger}
        type="button"
        className={cn(
          "studio-dropdown-trigger",
          variant === "plain" && "is-plain",
          open && "is-open",
        )}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        whileTap={{ scale: 0.97 }}
        transition={{ type: "spring", stiffness: 520, damping: 28 }}
        onClick={() => setOpen((current) => !current)}
      >
        {prefix && <span className="filter-name">{prefix}</span>}
        <span>{selected?.label ?? ""}</span>
        <motion.span
          className="studio-dropdown-chevron"
          animate={{ rotate: open ? 180 : 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 24 }}
        >
          <ChevronDown size={13} strokeWidth={1.8} aria-hidden="true" />
        </motion.span>
      </motion.button>

      <AnimatePresence>
        {open && (
          <motion.ul
            role="listbox"
            aria-label={ariaLabel}
            className={cn(
              "studio-dropdown-menu",
              align === "right" && "is-right",
            )}
            initial={{ opacity: 0, y: -4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 540, damping: 30 }}
          >
            {options.map((option) => {
              const active = option.value === value;
              return (
                <li key={option.value} role="option" aria-selected={active}>
                  <button
                    type="button"
                    className={cn(
                      "studio-dropdown-option",
                      active && "is-active",
                    )}
                    onClick={() => {
                      onChange(option.value);
                      setOpen(false);
                      trigger.current?.focus({ preventScroll: true });
                    }}
                  >
                    <span>{option.label}</span>
                    {active && (
                      <Check size={13} strokeWidth={2} aria-hidden="true" />
                    )}
                  </button>
                </li>
              );
            })}
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}
