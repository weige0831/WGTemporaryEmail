# -*- coding: utf-8 -*-
"""Insert the wildcard-domain i18n keys into every language file.

Home keys go into the `home` object (after `dialogHint:`), the admin hint into
the `admin` object (after `domainDnsHint:`). Language blocks appear in a fixed
order inside each file.
"""
import io
import re

HOME = {
"en": ['"Subdomain"', '"e.g. myteam (dots allowed: a.b)"',
       '"This domain accepts any subdomain, e.g. myteam.jsip.us. A random one is suggested."',
       '"Subdomain may only contain letters, digits and hyphens (dots allowed)"'],
"zh-CN": ['"子域名"', '"例如 myteam（可多级：a.b）"',
          '"该域名支持任意子域，例如 myteam.jsip.us；留空位置会自动生成一个随机子域"',
          '"子域名只能包含字母、数字、连字符（可以用点分层）"'],
"zh-TW": ['"子網域"', '"例如 myteam（可多層：a.b）"',
          '"該網域支援任意子網域，例如 myteam.jsip.us；會自動產生一個隨機子網域"',
          '"子網域只能包含字母、數字、連字號（可以用點分層）"'],
"ja": ['"サブドメイン"', '"例: myteam（a.b のように多階層も可）"',
       '"このドメインは任意のサブドメインを受け付けます（例: myteam.jsip.us）。空欄ならランダムに生成されます。"',
       '"サブドメインは英数字とハイフンのみ（ドットで階層化可）"'],
"ko": ['"서브도메인"', '"예: myteam (a.b 처럼 여러 단계 가능)"',
       '"이 도메인은 임의의 서브도메인을 허용합니다(예: myteam.jsip.us). 비워두면 무작위로 생성됩니다."',
       '"서브도메인은 영문·숫자·하이픈만 사용할 수 있습니다(점으로 단계 구분 가능)"'],
"es": ['"Subdominio"', '"p. ej. myteam (se permiten puntos: a.b)"',
       '"Este dominio acepta cualquier subdominio, p. ej. myteam.jsip.us. Se sugiere uno aleatorio."',
       '"El subdominio solo admite letras, dígitos y guiones (se permiten puntos)"'],
"fr": ['"Sous-domaine"', '"ex. myteam (points autorisés : a.b)"',
       '"Ce domaine accepte tout sous-domaine, par ex. myteam.jsip.us. Un nom aléatoire est proposé."',
       '"Le sous-domaine ne peut contenir que lettres, chiffres et tirets (points autorisés)"'],
"de": ['"Subdomain"', '"z. B. myteam (Punkte erlaubt: a.b)"',
       '"Diese Domain akzeptiert beliebige Subdomains, z. B. myteam.jsip.us. Ein zufälliges wird vorgeschlagen."',
       '"Subdomain darf nur Buchstaben, Ziffern und Bindestriche enthalten (Punkte erlaubt)"'],
"pt": ['"Subdomínio"', '"ex.: myteam (pontos permitidos: a.b)"',
       '"Este domínio aceita qualquer subdomínio, ex.: myteam.jsip.us. Um aleatório é sugerido."',
       '"O subdomínio só pode conter letras, dígitos e hífens (pontos permitidos)"'],
"ru": ['"Поддомен"', '"например, myteam (точки допустимы: a.b)"',
       '"Домен принимает любой поддомен, например myteam.jsip.us. Случайный предлагается автоматически."',
       '"Поддомен может содержать только буквы, цифры и дефисы (точки допустимы)"'],
"ar": ['"النطاق الفرعي"', '"مثال: myteam (يمكن استخدام النقاط: a.b)"',
       '"هذا النطاق يقبل أي نطاق فرعي، مثل myteam.jsip.us. ويُقترح اسم عشوائي."',
       '"النطاق الفرعي يقبل الأحرف والأرقام والشرطات فقط (ويمكن استخدام النقاط)"'],
"hi": ['"सबडोमेन"', '"उदा. myteam (बिंदु भी: a.b)"',
       '"यह डोमेन कोई भी सबडोमेन स्वीकार करता है, जैसे myteam.jsip.us। एक यादृच्छिक सुझाया जाता है।"',
       '"सबडोमेन में केवल अक्षर, अंक और हाइफ़न (बिंदु भी) हो सकते हैं"'],
"it": ['"Sottodominio"', '"es. myteam (punti consentiti: a.b)"',
       '"Questo dominio accetta qualsiasi sottodominio, es. myteam.jsip.us. Ne viene suggerito uno casuale."',
       '"Il sottodominio può contenere solo lettere, cifre e trattini (punti consentiti)"'],
"tr": ['"Alt alan adı"', '"ör. myteam (nokta kullanılabilir: a.b)"',
       '"Bu alan adı herhangi bir alt alan adını kabul eder, ör. myteam.jsip.us. Rastgele biri önerilir."',
       '"Alt alan adı yalnızca harf, rakam ve tire içerebilir (nokta kullanılabilir)"'],
"id": ['"Subdomain"', '"mis. myteam (titik boleh: a.b)"',
       '"Domain ini menerima subdomain apa pun, mis. myteam.jsip.us. Subdomain acak disarankan."',
       '"Subdomain hanya boleh berisi huruf, angka, dan tanda hubung (titik boleh)"'],
"vi": ['"Tên miền phụ"', '"ví dụ myteam (cho phép dấu chấm: a.b)"',
       '"Tên miền này chấp nhận mọi tên miền phụ, ví dụ myteam.jsip.us. Hệ thống gợi ý một tên ngẫu nhiên."',
       '"Tên miền phụ chỉ gồm chữ, số và dấu gạch nối (cho phép dấu chấm)"'],
}

ADMIN = {
"en": '"Wildcard supported: add *.example.com to accept any subdomain (a.example.com, a.b.example.com)."',
"zh-CN": '"支持泛解析：添加 *.example.com 即可接受任意子域（如 a.example.com、a.b.example.com）"',
"zh-TW": '"支援泛解析：加入 *.example.com 即可接受任意子網域（如 a.example.com、a.b.example.com）"',
"ja": '"ワイルドカード対応: *.example.com を追加すると任意のサブドメインを受け付けます（a.example.com / a.b.example.com）。"',
"ko": '"와일드카드 지원: *.example.com 을 추가하면 임의의 서브도메인을 허용합니다(a.example.com, a.b.example.com)."',
"es": '"Se admite comodín: añade *.example.com para aceptar cualquier subdominio (a.example.com, a.b.example.com)."',
"fr": '"Joker pris en charge : ajoutez *.example.com pour accepter tout sous-domaine (a.example.com, a.b.example.com)."',
"de": '"Wildcard unterstützt: *.example.com hinzufügen, um beliebige Subdomains zu akzeptieren (a.example.com, a.b.example.com)."',
"pt": '"Curinga suportado: adicione *.example.com para aceitar qualquer subdomínio (a.example.com, a.b.example.com)."',
"ru": '"Поддерживаются шаблоны: добавьте *.example.com, чтобы принимать любой поддомен (a.example.com, a.b.example.com)."',
"ar": '"يدعم النطاق الشامل: أضف *.example.com لقبول أي نطاق فرعي (a.example.com أو a.b.example.com)."',
"hi": '"वाइल्डकार्ड समर्थित: *.example.com जोड़ें ताकि कोई भी सबडोमेन स्वीकार हो (a.example.com, a.b.example.com)।"',
"it": '"Wildcard supportato: aggiungi *.example.com per accettare qualsiasi sottodominio (a.example.com, a.b.example.com)."',
"tr": '"Joker desteklenir: *.example.com ekleyerek herhangi bir alt alan adını kabul edin (a.example.com, a.b.example.com)."',
"id": '"Wildcard didukung: tambahkan *.example.com untuk menerima subdomain apa pun (a.example.com, a.b.example.com)."',
"vi": '"Hỗ trợ ký tự đại diện: thêm *.example.com để nhận mọi tên miền phụ (a.example.com, a.b.example.com)."',
}

HOME_KEYS = ["subdomainLabel", "subdomainPlaceholder", "subdomainHint", "subdomainInvalid"]

FILES = {
    "web/lib/i18n/en.ts": ["en"],
    "web/lib/i18n/extra-zh.ts": ["zh-CN", "zh-TW"],
    "web/lib/i18n/extra-jako.ts": ["ja", "ko"],
    "web/lib/i18n/extra-esfr.ts": ["es", "fr"],
    "web/lib/i18n/extra-dept.ts": ["de", "pt"],
    "web/lib/i18n/extra-ruar.ts": ["ru", "ar"],
    "web/lib/i18n/extra-hiit.ts": ["hi", "it"],
    "web/lib/i18n/extra-tridvi.ts": ["tr", "id", "vi"],
}

for path, langs in FILES.items():
    text = io.open(path, encoding="utf-8").read()
    if "subdomainHint" in text:
        print("skip:", path)
        continue
    lines = text.split("\n")
    out = []
    home_idx = admin_idx = 0
    for line in lines:
        out.append(line)
        if re.match(r"^\s*dialogHint:", line):
            lang = langs[home_idx]; home_idx += 1
            for key, value in zip(HOME_KEYS, HOME[lang]):
                out.append("    %s: %s," % (key, value))
        elif re.match(r"^\s*domainDnsHint:", line):
            lang = langs[admin_idx]; admin_idx += 1
            out.append("    wildcardHint: %s," % ADMIN[lang])
    assert home_idx == len(langs) and admin_idx == len(langs), (path, home_idx, admin_idx)
    io.open(path, "w", encoding="utf-8", newline="\n").write("\n".join(out))
    print("inserted:", path, langs)
