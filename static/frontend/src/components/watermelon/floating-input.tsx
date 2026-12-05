import { cn } from "@/lib/utils";
import { useId } from "react";

interface FloatingInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label: string;
}

/**
 * Input whose label rests inside the field and floats onto the border when
 * focused or filled. Floating is driven purely by CSS (:placeholder-shown,
 * :focus, :autofill) so password-manager autofill and controlled values
 * are always reflected without JS state.
 */
export function FloatingInput({ label, className, id, ...props }: FloatingInputProps) {
  const autoId = useId();
  const inputId = id ?? autoId;

  return (
    <div className="relative">
      <input
        id={inputId}
        className={cn(
          "peer h-11 w-full rounded-md border border-input bg-card px-3 text-base text-foreground shadow-subtle outline-none md:text-sm",
          "transition-[border-color,box-shadow] duration-150 hover:border-border-strong",
          "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/20",
          "aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-destructive/20",
          "disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        {...props}
        placeholder=" "
      />
      <label
        htmlFor={inputId}
        className={cn(
          "pointer-events-none absolute left-3 top-0 -translate-x-1 -translate-y-1/2 rounded-sm bg-card px-1 text-xs text-muted-foreground transition-all duration-150 ease-smooth",
          "peer-placeholder-shown:top-1/2 peer-placeholder-shown:translate-x-0 peer-placeholder-shown:bg-transparent peer-placeholder-shown:px-0 peer-placeholder-shown:text-sm",
          "peer-focus:top-0 peer-focus:-translate-x-1 peer-focus:bg-card peer-focus:px-1 peer-focus:text-xs peer-focus:text-primary",
          "peer-autofill:top-0 peer-autofill:-translate-x-1 peer-autofill:bg-card peer-autofill:px-1 peer-autofill:text-xs"
        )}
      >
        {label}
      </label>
    </div>
  );
}
