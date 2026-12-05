import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react"

import { useToast } from "@/hooks/use-toast"
import { cn } from "@/lib/utils"
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastProvider,
  ToastTitle,
  ToastViewport,
  type ToastProps,
} from "@/components/ui/toast"

const STATUS_ICON: Record<
  NonNullable<ToastProps["variant"]>,
  { icon: typeof Info; className: string } | null
> = {
  default: null,
  success: { icon: CircleCheck, className: "text-success" },
  warning: { icon: TriangleAlert, className: "text-warning" },
  info: { icon: Info, className: "text-info" },
  destructive: { icon: CircleAlert, className: "text-destructive" },
}

export function Toaster() {
  const { toasts } = useToast()

  return (
    <ToastProvider>
      {toasts.map(function ({ id, title, description, action, ...props }) {
        const status = STATUS_ICON[props.variant ?? "default"]
        const Icon = status?.icon
        return (
          <Toast key={id} {...props}>
            {Icon && (
              <Icon
                aria-hidden
                className={cn("mt-0.5 size-4 shrink-0", status.className)}
                strokeWidth={1.75}
              />
            )}
            <div className="grid min-w-0 flex-1 gap-0.5">
              {title && <ToastTitle>{title}</ToastTitle>}
              {description && (
                <ToastDescription>{description}</ToastDescription>
              )}
            </div>
            {action}
            <ToastClose />
          </Toast>
        )
      })}
      <ToastViewport />
    </ToastProvider>
  )
}
