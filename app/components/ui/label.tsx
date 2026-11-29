// Adapted from shadcn@4.23.0 new-york-v4. See LICENSE.shadcn.
// https://github.com/shadcn-ui/ui/blob/shadcn@4.23.0/apps/v4/registry/new-york-v4/ui/label.tsx
import * as React from "react";
import { cn } from "../../lib/cn";
import { Root as LabelPrimitive } from "@radix-ui/react-label";

function Label({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive>) {
  return (
    <LabelPrimitive
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Label };
