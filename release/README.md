# 发布包目录

这个目录存放**脱敏的源码包**，用于分发给其他部署者。

## 怎么产出

### 先配置敏感清单

线上域名、IP 这类标识放在 `release/sensitive.txt`（每行一条，已在 `.gitignore`
里排除）。它**不会**进入仓库，也**不会**进入发布包；打包时脚本会把这些值替换成
`example.com` / `203.0.113.10`，随后再扫描确认没有残留。没有这个文件时，脚本
只做通用检查（公网 IP、私钥、形似凭据的赋值），并打印一条提示。

也可以用环境变量代替：`RELEASE_SENSITIVE="a.com,b.com"`。

### 打包

每次改动提交之后（工作区必须干净，包里只会有 `HEAD` 的内容）：

```bash
python release/build.py            # 生成 tar.gz + zip + sha256
python release/build.py --dry-run  # 只做脱敏与扫描，不写文件
```

产物：

```
release/tempmail-server-<版本>.tar.gz
release/tempmail-server-<版本>.tar.gz.sha256
release/tempmail-server-<版本>.zip
release/tempmail-server-<版本>.zip.sha256
```

版本号取自 `api/app/main.py` 的 `version=`，与 CHANGELOG 保持一致。包内文件的权限取自
仓库（`setup.sh` 可执行，其余只读），与打包机器是 Windows 还是 Linux 无关。

## 包里有什么、没有什么

- **有**：全部跟踪的源码——api / mx / web / db（含迁移与初始 schema）/ docs / 各语言 README / 测试 / 部署脚本 / Dockerfile / compose。
- **没有**：`.git`、`node_modules`、`web/out`、`.venv*`、`__pycache__`、任何本地配置（`config.yaml`、`.env`、证书与私钥）。这些本来就不在版本控制里，`git archive` 只打包跟踪文件。
- **脱敏**：`sensitive.txt` 里的标识会在打包时替换为示例值（不区分大小写）。随后对整个包做一次扫描：残留的标识、公网 IP、任何形式的私钥、形似凭据的赋值和 URL 里的密码、常见服务的令牌格式，任何一处命中都会让构建**失败**而不是产出包——通用检查只拦截、不替换。报告只给出文件和行号，不打印命中的内容。不是 UTF-8 文本的文件、二进制文件和压缩包无法扫描，同样会被拒绝。脚本本身也不含任何真实域名——清单在仓库之外。

允许的例外（有意为之）：

| 内容 | 原因 |
|---|---|
| `web/placeholder/key.pem` | 自签占位证书，仅在尚无正式证书时使用，且随镜像公开发布 |
| `54.240.26.0`（CHANGELOG 中） | 第三方（AWS SES）发信网段，用于说明历史问题，不是本服务地址 |
| `1.2.3.4`（测试里） | 限流器测试用的占位字符串 |

## 校验

```bash
sha256sum -c tempmail-server-<版本>.tar.gz.sha256    # Linux / macOS
certutil -hashfile tempmail-server-<版本>.zip SHA256 # Windows
```

## 注意

生成物（`*.tar.gz`、`*.zip`、`*.sha256`）在根 `.gitignore` 中被忽略，不会进入仓库——它们是构建产物，按需分发即可。如果你希望把包也纳入版本控制（例如 GitHub 账户恢复后随仓库发布），删掉 `.gitignore` 里对应的三行即可。
