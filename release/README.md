# 发布包目录

这个目录存放**脱敏的源码包**，用于分发给其他部署者。

## 怎么产出

每次改动提交之后（工作区必须干净，包里只会有 `HEAD` 的内容）：

```bash
python release/build.py            # 生成 tar.gz + zip + sha256
python release/build.py --dry-run  # 只做脱敏与扫描，不写文件
```

产物：

```
release/tempmail-server-<版本>-src.tar.gz
release/tempmail-server-<版本>-src.tar.gz.sha256
release/tempmail-server-<版本>-src.zip
release/tempmail-server-<版本>-src.zip.sha256
```

版本号取自 `api/app/main.py` 的 `version=`，与 CHANGELOG 保持一致。

## 包里有什么、没有什么

- **有**：全部跟踪的源码——api / mx / web / db（含迁移与初始 schema）/ docs / 各语言 README / 测试 / 部署脚本 / Dockerfile / compose。
- **没有**：`.git`、`node_modules`、`web/out`、`.venv*`、`__pycache__`、任何本地配置（`config.yaml`、`.env`、证书与私钥）。这些本来就不在版本控制里，`git archive` 只打包跟踪文件。
- **脱敏**：真实部署域名会在打包时替换为示例域名（`mail.twcdk.com` → `mail.example.com`），随后对整个包做一次扫描；只要还有真实域名、公网 IP、私钥或形似凭据的赋值残留，构建就会**失败**而不是产出包。

允许的例外（有意为之）：

| 内容 | 原因 |
|---|---|
| `web/placeholder/key.pem` | 自签占位证书，仅在尚无正式证书时使用，且随镜像公开发布 |
| `54.240.26.0`（CHANGELOG 中） | 第三方（AWS SES）发信网段，用于说明历史问题，不是本服务地址 |
| `1.2.3.4`（测试里） | 限流器测试用的占位字符串 |

## 校验

```bash
sha256sum -c tempmail-server-<版本>-src.tar.gz.sha256    # Linux / macOS
certutil -hashfile tempmail-server-<版本>-src.zip SHA256 # Windows
```

## 注意

生成物（`*.tar.gz`、`*.zip`、`*.sha256`）在根 `.gitignore` 中被忽略，不会进入仓库——它们是构建产物，按需分发即可。如果你希望把包也纳入版本控制（例如 GitHub 账户恢复后随仓库发布），删掉 `.gitignore` 里对应的三行即可。
