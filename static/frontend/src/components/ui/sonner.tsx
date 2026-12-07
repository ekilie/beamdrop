import { useTheme } from "next-themes"
import {
  CircleAlert,
  CircleCheck,
  Info,
  LoaderCircle,
  TriangleAlert,
  X,
} from "lucide-react"
import { Toaster as Sonner, toast } from "sonner"

type ToasterProps = React.ComponentProps<typeof Sonner>

const iconProps = { className: "size-4", strokeWidth: 1.75 } as const

const Toaster = ({ ...props }: ToasterProps) => {
  const { resolvedTheme } = useTheme()

  return (
    <Sonner
      theme={(resolvedTheme ?? "light") as ToasterProps["theme"]}
      className="toaster group"
      position="bottom-right"
      closeButton
      visibleToasts={4}
      gap={8}
      icons={{
        success: <CircleCheck {...iconProps} />,
        info: <Info {...iconProps} />,
        warning: <TriangleAlert {...iconProps} />,
        error: <CircleAlert {...iconProps} />,
        loading: <LoaderCircle {...iconProps} className="size-4 animate-spin" />,
        close: <X className="size-3.5" strokeWidth={1.75} />,
      }}
      toastOptions={{
        classNames: {
          toast:
            "group toast font-sans group-[.toaster]:items-start group-[.toaster]:gap-3 group-[.toaster]:rounded-lg group-[.toaster]:border group-[.toaster]:border-border group-[.toaster]:bg-card group-[.toaster]:p-3.5 group-[.toaster]:text-card-foreground group-[.toaster]:shadow-float",
          title: "text-sm font-medium leading-5 text-foreground",
          description: "group-[.toast]:text-xs group-[.toast]:leading-5 group-[.toast]:text-muted-foreground [text-wrap:pretty]",
          icon: "group-[.toast]:mt-0.5 group-[.toast]:size-4 group-[.toast]:text-muted-foreground",
          success: "[&_[data-icon]]:!text-success",
          error: "[&_[data-icon]]:!text-destructive",
          warning: "[&_[data-icon]]:!text-warning",
          info: "[&_[data-icon]]:!text-info",
          actionButton:
            "group-[.toast]:!h-7 group-[.toast]:!rounded-md group-[.toast]:!bg-primary group-[.toast]:!px-2.5 group-[.toast]:!text-xs group-[.toast]:!font-medium group-[.toast]:!text-primary-foreground",
          cancelButton:
            "group-[.toast]:!h-7 group-[.toast]:!rounded-md group-[.toast]:!bg-secondary group-[.toast]:!px-2.5 group-[.toast]:!text-xs group-[.toast]:!font-medium group-[.toast]:!text-secondary-foreground",
          closeButton:
            "group-[.toast]:!border-border group-[.toast]:!bg-card group-[.toast]:!text-muted-foreground group-[.toast]:hover:!bg-accent group-[.toast]:hover:!text-foreground",
        },
      }}
      {...props}
    />
  )
}

export { Toaster, toast }
