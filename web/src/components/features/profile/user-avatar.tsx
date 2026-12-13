import { Cat, Flame, Ghost, Heart, Moon, Rocket, Star, Sun, UserRound, Zap, type LucideIcon } from "lucide-react";

import { IconTile, hueFor } from "@/components/ui/icon-tile";
import { cn } from "@/lib/utils";

export type Avatar = { kind: "image" | "icon"; value: string };

// Glyphs a user can pick besides emoji; the stored value is the name.
export const AVATAR_ICONS: Record<string, LucideIcon> = { rocket: Rocket, zap: Zap, flame: Flame, star: Star, cat: Cat, ghost: Ghost, heart: Heart, moon: Moon, sun: Sun };

const SIZE = { xs: "size-5 text-[11px]", sm: "size-6 text-[13px]", md: "size-8 text-base", lg: "size-11 text-xl", xl: "size-20 text-4xl" } as const;

// UserAvatar shows the user's photo, their chosen emoji/icon, or a tinted tile by name.
export function UserAvatar({ name, avatar, size = "sm", className }: { name: string; avatar?: Avatar | null; size?: keyof typeof SIZE; className?: string }) {
  const base = cn("inline-grid shrink-0 place-items-center overflow-hidden rounded-full", SIZE[size], className);
  if (avatar?.kind === "image") {
    return <img src={avatar.value} alt="" className={cn(base, "object-cover")} />;
  }
  if (avatar?.kind === "icon") {
    const Icon = AVATAR_ICONS[avatar.value];
    return (
      <span aria-hidden="true" className={cn(base, "bg-panel leading-none ring-1 ring-line")}>
        {Icon ? <Icon className="size-[55%]" /> : avatar.value}
      </span>
    );
  }
  return <IconTile icon={UserRound} hue={hueFor(name)} size={size === "xl" ? "xl" : size === "lg" ? "lg" : size === "md" ? "md" : size === "sm" ? "sm" : "xs"} className={cn("rounded-full", className)} />;
}
