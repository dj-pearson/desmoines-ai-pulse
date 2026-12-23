import { Link, useLocation } from "react-router-dom";
import {
  ArrowLeft,
  BarChart3,
  BookOpen,
  Bot,
  Briefcase,
  Building2,
  ChevronDown,
  CreditCard,
  FileText,
  Flame,
  HandCoins,
  Headset,
  Hotel,
  Image as ImageIcon,
  Inbox,
  LandPlot,
  LifeBuoy,
  Mail,
  Menu as MenuIcon,
  Mountain,
  Trophy,
  Route as RouteIcon,
  MessageCircle,
  Music,
  Receipt,
  Search,
  Settings,
  Share2,
  Shield,
  ShieldCheck,
  FileClock,
  Sparkles,
  Tag,
  TreeDeciduous,
  TrendingUp,
  Users,
  UtensilsCrossed,
  Wrench,
} from "lucide-react";
import { useState, type ComponentType } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { cn } from "@/lib/utils";
import { useAdminAuth, type UserRole } from "@/hooks/useAdminAuth";
import { roleAtLeast } from "@/lib/roles";

interface NavItem {
  label: string;
  href: string;
  icon: ComponentType<{ className?: string }>;
  description?: string;
}

interface NavGroup {
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /**
   * Lowest role allowed to see this group. moderator < admin < root_admin.
   */
  minRole: "moderator" | "admin" | "root_admin";
  items: NavItem[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    key: "content",
    label: "Content",
    icon: FileText,
    minRole: "moderator",
    items: [
      { label: "All content", href: "/admin/content", icon: FileText, description: "Events, restaurants, articles" },
      { label: "Hotels", href: "/admin/hotels", icon: Hotel },
      { label: "Attractions", href: "/admin/attractions", icon: LandPlot },
      { label: "Playgrounds", href: "/admin/playgrounds", icon: TreeDeciduous },
      { label: "Event submissions", href: "/admin/event-submissions", icon: Inbox, description: "User-submitted events queue" },
      { label: "Business claims", href: "/admin/business-claims", icon: Building2, description: "Owners claiming their listing" },
      { label: "Closure reviews", href: "/admin/closure-reviews", icon: Building2, description: "Restaurants that may have closed" },
      { label: "Restaurant candidates", href: "/admin/restaurant-candidates", icon: UtensilsCrossed, description: "Places the weekly search found" },
      { label: "Menus", href: "/admin/menus", icon: UtensilsCrossed },
      { label: "Media", href: "/admin/media", icon: ImageIcon },
    ],
  },
  {
    key: "growth",
    label: "Growth",
    icon: TrendingUp,
    minRole: "admin",
    items: [
      { label: "Campaigns", href: "/admin/campaigns", icon: CreditCard },
      { label: "Deals", href: "/admin/deals", icon: Tag },
      { label: "Seasonal guides", href: "/admin/guides", icon: BookOpen, description: "The editorial guides at /guides" },
      { label: "Venue pages", href: "/admin/venue-pages", icon: Music, description: "The venues at /music/venues" },
      { label: "Trails", href: "/admin/trails", icon: Mountain, description: "The trails at /outdoors" },
      { label: "Teams", href: "/admin/teams", icon: Trophy, description: "The teams at /sports" },
      { label: "Itineraries", href: "/admin/itineraries", icon: RouteIcon, description: "The plans at /itineraries" },
      { label: "Meeting venues", href: "/admin/meeting-venues", icon: Building2, description: "The venues at /group-travel" },
      { label: "Email", href: "/admin/email", icon: Mail },
      { label: "Social", href: "/admin/social", icon: Share2 },
      { label: "Partnerships", href: "/admin/partnerships", icon: HandCoins },
      { label: "CRM", href: "/admin/crm", icon: Briefcase, description: "Advertiser leads + pipeline" },
    ],
  },
  {
    key: "insights",
    label: "Insights",
    icon: BarChart3,
    minRole: "moderator",
    items: [
      { label: "Analytics", href: "/admin/analytics-dashboard", icon: BarChart3 },
      { label: "SEO", href: "/admin/seo", icon: Search, description: "Search Console performance + SEO tools" },
      { label: "Lifecycle", href: "/admin/lifecycle", icon: Users, description: "User lifecycle stages + transitions" },
      { label: "Feedback", href: "/admin/feedback", icon: MessageCircle },
      { label: "Trending tuner", href: "/admin/trending", icon: Flame },
    ],
  },
  {
    key: "operations",
    label: "Operations",
    icon: Wrench,
    minRole: "admin",
    items: [
      { label: "AI tools", href: "/admin/ai", icon: Bot },
      { label: "Agents", href: "/admin/agents", icon: Bot, description: "Autonomous agent control plane" },
      { label: "Escalation inbox", href: "/admin/inbox", icon: Inbox, description: "Tier-2/3 agent tasks for a human" },
      { label: "Action approvals", href: "/admin/approvals", icon: ShieldCheck, description: "Approve risky agent actions" },
      { label: "Agent audit", href: "/admin/agent-audit", icon: FileClock, description: "Immutable agent action trail" },
      { label: "Support console", href: "/admin/support", icon: Headset, description: "Tier-2/3 ticket workspace" },
      { label: "Support tickets", href: "/admin/support-tickets", icon: LifeBuoy, description: "Classified tickets, SLA, corrections" },
      { label: "Support KB", href: "/admin/support-kb", icon: BookOpen, description: "Knowledge base for the support agent" },
      { label: "Site tools", href: "/admin/tools", icon: Wrench },
      { label: "Refunds", href: "/admin/refunds", icon: Receipt },
      { label: "Security", href: "/admin/security", icon: Shield },
      { label: "System", href: "/admin/system", icon: Settings },
    ],
  },
];

function canSeeGroup(group: NavGroup, role: UserRole): boolean {
  // WEB-AUTH-010: the shared ranking. This file kept its own ROLE_RANK map,
  // inverted relative to ROLE_PRECEDENCE - they agreed, but by coincidence, and
  // it was the fourth place in the codebase that decided what outranks what.
  return roleAtLeast(role, group.minRole);
}

function isActiveItem(pathname: string, href: string): boolean {
  if (href === "/admin") return pathname === "/admin";
  return pathname.startsWith(href);
}

function isActiveGroup(pathname: string, group: NavGroup): boolean {
  return group.items.some((item) => isActiveItem(pathname, item.href));
}

function GroupPopover({
  group,
  pathname,
}: {
  group: NavGroup;
  pathname: string;
}) {
  const [open, setOpen] = useState(false);
  const Icon = group.icon;
  const active = isActiveGroup(pathname, group);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap",
            active
              ? "bg-primary/10 text-primary border border-primary/20"
              : "hover:bg-accent hover:text-accent-foreground text-muted-foreground",
          )}
        >
          <Icon className="h-4 w-4" />
          <span>{group.label}</span>
          <ChevronDown className="h-3 w-3 opacity-60" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1">
        <ul className="space-y-0.5">
          {group.items.map((item) => {
            const ItemIcon = item.icon;
            const itemActive = isActiveItem(pathname, item.href);
            return (
              <li key={item.href}>
                <Link
                  to={item.href}
                  onClick={() => setOpen(false)}
                  className={cn(
                    "flex items-start gap-2.5 px-3 py-2 rounded-md text-sm transition-colors",
                    itemActive
                      ? "bg-primary text-primary-foreground"
                      : "hover:bg-accent text-foreground",
                  )}
                >
                  <ItemIcon className="h-4 w-4 mt-0.5 flex-shrink-0" />
                  <div className="min-w-0">
                    <div className="font-medium leading-snug">{item.label}</div>
                    {item.description && (
                      <div
                        className={cn(
                          "text-xs leading-tight mt-0.5",
                          itemActive
                            ? "text-primary-foreground/80"
                            : "text-muted-foreground",
                        )}
                      >
                        {item.description}
                      </div>
                    )}
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function MobileNav({
  groups,
  pathname,
}: {
  groups: NavGroup[];
  pathname: string;
}) {
  const [open, setOpen] = useState(false);
  const defaultOpenGroups = groups
    .filter((g) => isActiveGroup(pathname, g))
    .map((g) => g.key);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="sm" className="md:hidden gap-2">
          <MenuIcon className="h-4 w-4" />
          <span className="text-sm">Menu</span>
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 p-4">
        <SheetHeader className="mb-3">
          <SheetTitle className="flex items-center gap-2 text-base">
            <Shield className="h-4 w-4 text-primary" />
            Admin
          </SheetTitle>
        </SheetHeader>
        <Link
          to="/admin"
          onClick={() => setOpen(false)}
          className={cn(
            "flex items-center gap-2 px-3 py-2 rounded-md text-sm font-medium mb-2",
            pathname === "/admin"
              ? "bg-primary text-primary-foreground"
              : "hover:bg-accent text-foreground",
          )}
        >
          <Sparkles className="h-4 w-4" />
          Overview
        </Link>
        <Accordion
          type="multiple"
          defaultValue={defaultOpenGroups}
          className="w-full"
        >
          {groups.map((group) => {
            const GroupIcon = group.icon;
            return (
              <AccordionItem key={group.key} value={group.key}>
                <AccordionTrigger className="py-2 text-sm font-medium hover:no-underline">
                  <span className="flex items-center gap-2">
                    <GroupIcon className="h-4 w-4" />
                    {group.label}
                  </span>
                </AccordionTrigger>
                <AccordionContent>
                  <ul className="space-y-0.5 pl-2">
                    {group.items.map((item) => {
                      const ItemIcon = item.icon;
                      const itemActive = isActiveItem(pathname, item.href);
                      return (
                        <li key={item.href}>
                          <Link
                            to={item.href}
                            onClick={() => setOpen(false)}
                            className={cn(
                              "flex items-center gap-2 px-3 py-2 rounded-md text-sm transition-colors",
                              itemActive
                                ? "bg-primary text-primary-foreground"
                                : "hover:bg-accent text-foreground",
                            )}
                          >
                            <ItemIcon className="h-4 w-4" />
                            {item.label}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </AccordionContent>
              </AccordionItem>
            );
          })}
        </Accordion>
      </SheetContent>
    </Sheet>
  );
}

export default function AdminNav() {
  const location = useLocation();
  const { userRole } = useAdminAuth();

  const visibleGroups = NAV_GROUPS.filter((g) => canSeeGroup(g, userRole));

  return (
    <nav className="bg-card border-b border-border sticky top-0 z-40">
      <div className="flex items-center justify-between px-4 py-2 gap-2">
        <div className="flex items-center gap-2 flex-shrink-0">
          <Shield className="h-5 w-5 text-primary" />
          <span className="font-semibold hidden sm:inline">Admin</span>
        </div>

        {/* Mobile: hamburger Sheet */}
        <MobileNav groups={visibleGroups} pathname={location.pathname} />

        {/* Desktop: overview + group popovers */}
        <div className="hidden md:flex flex-1 overflow-x-auto mx-4">
          <div className="flex items-center gap-1 min-w-max">
            <Link
              to="/admin"
              className={cn(
                "flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap",
                location.pathname === "/admin"
                  ? "bg-primary text-primary-foreground"
                  : "hover:bg-accent hover:text-accent-foreground text-muted-foreground",
              )}
            >
              <Sparkles className="h-4 w-4" />
              Overview
            </Link>
            {visibleGroups.map((group) => (
              <GroupPopover
                key={group.key}
                group={group}
                pathname={location.pathname}
              />
            ))}
          </div>
        </div>

        <Button asChild variant="outline" size="sm" className="flex-shrink-0 gap-2">
          <Link to="/">
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">Back to Site</span>
          </Link>
        </Button>
      </div>
    </nav>
  );
}

