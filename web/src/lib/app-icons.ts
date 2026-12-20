import {
  Bell, Bot, Box, ChartColumn, Clock, Cloud, CreditCard, Code, Cpu, Database, Globe, Heart, Image, Key, Link2, Mail,
  Music, Rocket, Shield, ShoppingCart, Star, Terminal, Users, Zap, type LucideIcon,
} from "lucide-react";

import type { Hue } from "@/components/ui/icon-tile";

// The icons an app can wear; the ids are the server's APP_ICONS list (server/src/apps/icons.ts).
export const APP_ICONS: Record<string, LucideIcon> = {
  box: Box, globe: Globe, zap: Zap, rocket: Rocket, database: Database, cloud: Cloud, cpu: Cpu, code: Code,
  terminal: Terminal, bot: Bot, bell: Bell, mail: Mail, "shopping-cart": ShoppingCart, "credit-card": CreditCard,
  image: Image, music: Music, chart: ChartColumn, shield: Shield, key: Key, link: Link2, clock: Clock, users: Users,
  heart: Heart, star: Star,
};

export const APP_HUES: readonly Hue[] = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red", "teal"];
