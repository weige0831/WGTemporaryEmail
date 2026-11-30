#!/usr/bin/env python3
"""Check the i18n dictionaries for cross-language contamination.

The dictionaries are plain objects split into per-language blocks; a copy-paste
or a scripted insertion can silently put one language's text into another
block, which is invisible until someone reads that language.

Run from web/:
    python scripts/check_i18n.py        # exit 1 when something is wrong

Checks per language block:
  - Traditional-only characters in zh-CN (and Simplified-only in zh-TW)
  - Hangul in Japanese, kana in Korean
  - Latin-only text in Arabic, Hindi or Russian
  - the same long sentence in two different languages

Placeholder-style keys are skipped: values such as "admin@example.com" are
examples by design and are not translated.
"""
import io
import re
import sys
from collections import defaultdict

BASE = {
    "lib/i18n/zh-CN.ts": ["zh-CN"], "lib/i18n/zh-TW.ts": ["zh-TW"],
    "lib/i18n/ja.ts": ["ja"], "lib/i18n/ko.ts": ["ko"],
    "lib/i18n/es.ts": ["es"], "lib/i18n/fr.ts": ["fr"],
    "lib/i18n/de.ts": ["de"], "lib/i18n/pt.ts": ["pt"],
    "lib/i18n/ru.ts": ["ru"], "lib/i18n/ar.ts": ["ar"],
    "lib/i18n/hi.ts": ["hi"], "lib/i18n/it.ts": ["it"],
    "lib/i18n/tr.ts": ["tr"], "lib/i18n/id.ts": ["id"],
    "lib/i18n/vi.ts": ["vi"],
}
EXTRA = {
    "lib/i18n/en.ts": ["en"],
    "lib/i18n/extra-zh.ts": ["zh-CN", "zh-TW"],
    "lib/i18n/extra-jako.ts": ["ja", "ko"],
    "lib/i18n/extra-esfr.ts": ["es", "fr"],
    "lib/i18n/extra-dept.ts": ["de", "pt"],
    "lib/i18n/extra-ruar.ts": ["ru", "ar"],
    "lib/i18n/extra-hiit.ts": ["hi", "it"],
    "lib/i18n/extra-tridvi.ts": ["tr", "id", "vi"],
}

# Characters that only occur in one of the two Chinese scripts.
TRAD_ONLY = set("於網顯設項資務個這為說選傳請檔檢連體還開關們來時樣應該這麼實語譯頁覽訊預")
SIMP_ONLY = set("于网显设项资务个这为说选传请档检连体还开关们来时样应该这么实语译页览讯预")

KANA = re.compile("[\u3040-\u30ff]")
HANGUL = re.compile("[\uac00-\ud7af]")
ARABIC = re.compile("[\u0600-\u06ff]")
DEVANAGARI = re.compile("[\u0900-\u097f]")
CYRILLIC = re.compile("[\u0400-\u04ff]")

# Strings that are identical in several languages by design, not because a
# block was copied: Spanish and Portuguese share these TLS terms,
# "Panel HTTPS: https://{host}" reads the same in en/es/de/tr/id, and the
# scope hints are endpoint paths.
SAME_BY_DESIGN = {"tlsTitle", "tlsIssueBtn", "httpsUrl", "scopePermanentCreateHint", "scopeShortDomainsHint"}


def parse_blocks(path, langs):
    """Return [(lang, {key: value})] in block order."""
    lines = io.open(path, encoding="utf-8").read().split("\n")
    current = [{} for _ in langs]
    # Base dictionaries hold one language; extra files start a block at each
    # "export const extra...".
    block = -1 if path.startswith("lib/i18n/extra-") else 0
    for i, line in enumerate(lines):
        if re.match(r"^export const extra\w+: (?:Deep)?Partial<Dict> = \{$", line):
            block += 1
            continue
        if not 0 <= block < len(langs):
            continue
        m = re.match(r'^\s*(\w+):\s*"(.*)",?\s*$', line)
        if m:
            current[block][m.group(1)] = m.group(2)
            continue
        m2 = re.match(r"^\s*(\w+):\s*$", line)
        if m2 and i + 1 < len(lines):
            m3 = re.match(r'^"(.*)",?$', lines[i + 1].strip())
            if m3:
                current[block][m2.group(1)] = m3.group(1)
    return [(langs[i], current[i]) for i in range(len(langs))]


def main() -> int:
    findings = []
    values = defaultdict(dict)   # key -> lang -> (value, path)

    for path, langs in list(BASE.items()) + list(EXTRA.items()):
        for lang, entries in parse_blocks(path, langs):
            for key, value in entries.items():
                values[key][lang] = (value, path)
                if key.lower().endswith("placeholder"):
                    continue
                if key in SAME_BY_DESIGN:
                    continue
                if lang == "zh-CN":
                    bad = [c for c in value if c in TRAD_ONLY]
                    if bad:
                        findings.append((path, lang, key, "繁体字: " + "".join(sorted(set(bad))), value))
                elif lang == "zh-TW":
                    bad = [c for c in value if c in SIMP_ONLY]
                    if bad:
                        findings.append((path, lang, key, "简体字: " + "".join(sorted(set(bad))), value))
                elif lang == "ja" and HANGUL.search(value):
                    findings.append((path, lang, key, "含韩文", value))
                elif lang == "ko" and KANA.search(value):
                    findings.append((path, lang, key, "含假名", value))
                elif lang == "ar" and len(value) >= 15 and not ARABIC.search(value):
                    findings.append((path, lang, key, "无阿拉伯文", value))
                elif lang == "hi" and len(value) >= 15 and not DEVANAGARI.search(value):
                    findings.append((path, lang, key, "无天城文", value))
                elif lang == "ru" and len(value) >= 15 and not CYRILLIC.search(value):
                    findings.append((path, lang, key, "无西里尔文", value))

    for key, per_lang in values.items():
        if key in SAME_BY_DESIGN:
            continue
        codes = list(per_lang)
        for i in range(len(codes)):
            for j in range(i + 1, len(codes)):
                a, pa = per_lang[codes[i]]
                b, _ = per_lang[codes[j]]
                if a == b and len(a) >= 25:
                    findings.append((pa, codes[i] + "/" + codes[j], key, "两语言文本完全相同", a))

    print("scanned %d keys across %d files" % (len(values), len(BASE) + len(EXTRA)))
    if not findings:
        print("no cross-language contamination found")
        return 0
    for path, lang, key, reason, sample in findings:
        print("  [%s] %s: %s\n      %s\n      %s" % (lang, key, reason, path, sample[:80]))
    print("%d finding(s)" % len(findings))
    return 1


if __name__ == "__main__":
    sys.exit(main())
