"use client"

import { Clock, Database, EyeOff, Github, ShieldCheck } from "lucide-react"
import { TextPageShell, TextSection } from "@/components/text-page"
import { useI18n } from "@/lib/i18n"

const REPO_URL = "https://github.com/weige0831/WGTemporaryEmail"

export default function PrivacyPage() {
  const { t } = useI18n()

  return (
    <TextPageShell title={t("privacy.privacyTitle")} description={t("privacy.privacyDesc")}>
      <div className="space-y-4">
        <p className="text-[15px] leading-7 text-foreground/80">{t("privacy.scopeNote")}</p>

        <TextSection icon={Database} title={t("privacy.collectTitle")}>
          <p>{t("privacy.collectP1")}</p>
          <ul>
            <li>{t("privacy.collectL1")}</li>
            <li>{t("privacy.collectL2")}</li>
            <li>{t("privacy.collectL3")}</li>
          </ul>
          <p>{t("privacy.collectP2")}</p>
        </TextSection>

        <TextSection icon={Clock} tone={5} title={t("privacy.retentionTitle")}>
          <ul>
            <li>{t("privacy.retentionL1")}</li>
            <li>{t("privacy.permanentMailboxNote")}</li>
            <li>{t("privacy.retentionL2")}</li>
            <li>{t("privacy.retentionL3")}</li>
            <li>{t("privacy.storageNote")}</li>
            <li>{t("privacy.retentionL4")}</li>
          </ul>
        </TextSection>

        <TextSection icon={EyeOff} tone={1} title={t("privacy.notCollectTitle")}>
          <ul>
            <li>{t("privacy.notCollectL1")}</li>
            <li>{t("privacy.notCollectL2")}</li>
            <li>{t("privacy.notCollectL3")}</li>
          </ul>
        </TextSection>

        <TextSection icon={ShieldCheck} tone={6} title={t("privacy.securityTitle")}>
          <ul>
            <li>{t("privacy.securityL1")}</li>
            <li>{t("privacy.securityL2")}</li>
            <li>{t("privacy.securityL3")}</li>
            <li>{t("privacy.securityL4")}</li>
            <li>{t("privacy.tlsNote")}</li>
          </ul>
        </TextSection>

        <TextSection title={t("privacy.disclaimerTitle")}>
          <p>{t("privacy.disclaimerP1")}</p>
          <p>{t("privacy.disclaimerP2")}</p>
        </TextSection>

        <TextSection icon={Github} tone={7} title={t("privacy.contactTitle")}>
          <p>
            {t("privacy.contactP1")}{" "}
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="break-all font-mono text-sm">
              {REPO_URL}
            </a>
          </p>
          <p className="text-muted-foreground">{t("privacy.contactP2")}</p>
        </TextSection>
      </div>
    </TextPageShell>
  )
}
