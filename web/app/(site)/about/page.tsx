"use client"

import {
  Code,
  ExternalLink,
  Gauge,
  Github,
  Globe,
  HeartHandshake,
  Inbox as InboxIcon,
  KeyRound,
  LayoutDashboard,
  Mail,
  Pin,
  Shield,
  Trash2,
  Wrench,
  Zap,
} from "lucide-react"
import { TextPageShell, TextSection } from "@/components/text-page"
import { toneOf } from "@/components/tones"
import { buttonVariants } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { cn } from "@/lib/utils"

const REPO_URL = "https://github.com/weige0831/WGTemporaryEmail"
const DEMO_URL = "https://mail.minecraft.fashion/"

// The two projects this one is built on.
const UPSTREAM = [
  { href: "https://github.com/Lm36/tempmail-server", name: "Lm36/tempmail-server", what: "FastAPI REST API · Go SMTP/MX · PostgreSQL" },
  { href: "https://github.com/Lm36/mailbucket", name: "Lm36/mailbucket", what: "Next.js user frontend" },
]

export default function AboutPage() {
  const { t } = useI18n()

  // What it does: an icon and two lines each, enough to be scanned. The
  // colour of the tile is by what a thing is: the colour of its mailbox where
  // it is one, green for what is checked, gold for what is instant.
  const features = [
    { icon: Zap, tone: 5, title: t("about.feature1T"), desc: t("about.feature1D") },
    { icon: Trash2, tone: 1, title: t("about.feature2T"), desc: t("about.feature2D") },
    { icon: Shield, tone: 6, title: t("about.feature3T"), desc: t("about.feature3D") },
    { icon: Mail, tone: 0, title: t("about.feature4T"), desc: t("about.feature4D") },
    { icon: Code, tone: 8, title: t("about.feature5T"), desc: t("about.feature5D") },
    { icon: HeartHandshake, tone: 3, title: t("about.feature6T"), desc: t("about.feature6D") },
    { icon: Pin, tone: 4, title: t("about.feature7T"), desc: t("about.feature7D") },
    { icon: Globe, tone: 7, title: t("about.feature8T"), desc: t("about.feature8D") },
    { icon: KeyRound, tone: 1, title: t("about.feature9T"), desc: t("about.feature9D") },
    { icon: LayoutDashboard, tone: 2, title: t("about.feature10T"), desc: t("about.feature10D") },
    { icon: Wrench, tone: 5, title: t("about.feature11T"), desc: t("about.feature11D") },
    { icon: Gauge, tone: 8, title: t("about.feature12T"), desc: t("about.feature12D") },
  ]

  return (
    <TextPageShell title={t("about.aboutTitle")} description={t("about.aboutDesc")} width="wide">
      <div className="space-y-3 text-[15px] leading-7 text-foreground/80">
        <p>{t("about.aboutP1")}</p>
        <p>{t("about.aboutP2")}</p>
      </div>

      {/* What it does: an icon and two lines each, enough to be scanned. */}      <ul className="mt-10 grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
        {features.map((feature, index) => {
          const Icon = feature.icon
          return (
            <li
              key={feature.title}
              className="flex animate-fade-up gap-3"
              style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }}
            >
              <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg", toneOf(feature.tone))}>
                <Icon className="h-[18px] w-[18px]" aria-hidden />
              </span>
              <div className="min-w-0">
                {/* The line of the title as high as the tile beside it: the two
                    are centred on each other (top to top, the tile's middle
                    was 6px below the line's). */}
                <p className="text-sm font-semibold leading-9">{feature.title}</p>
                <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">{feature.desc}</p>
              </div>
            </li>
          )
        })}
      </ul>

      <div className="mt-12">
        <TextSection icon={Github} tone={7} title={t("about.relationTitle")}>
          <p>{t("about.relationDesc")}</p>
          <ul>
            {UPSTREAM.map((project) => (
              <li key={project.href}>
                <a href={project.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium">
                  {project.name}
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
                <span className="text-muted-foreground"> - {project.what}</span>
              </li>
            ))}
          </ul>
          <p>{t("about.relationP1")}</p>
          <p className="text-muted-foreground">{t("about.relationP2")}</p>
          <p className="text-muted-foreground">{t("about.relationP3")}</p>
        </TextSection>

        <TextSection icon={Code} tone={8} title={t("about.sourceTitle")}>
          <p>{t("about.sourceDesc")}</p>
          <p>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 break-all font-mono text-sm"
            >
              {REPO_URL}
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
            </a>
          </p>
          <p>
            <span className="text-muted-foreground">{t("about.demoLabel")}: </span>
            <a
              href={DEMO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 break-all font-mono text-sm"
            >
              {DEMO_URL}
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden />
            </a>
          </p>
          <p className="text-muted-foreground">{t("about.sourceNote")}</p>
          <div className="flex flex-wrap gap-2 pt-2 text-foreground">
            <a href="/" className={buttonVariants()}>
              <InboxIcon className="h-4 w-4" aria-hidden />
              {t("notFound.back")}
            </a>
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "outline" })}>
              <Github className="h-4 w-4" aria-hidden />
              GitHub
            </a>
          </div>
        </TextSection>
      </div>
    </TextPageShell>
  )
}
