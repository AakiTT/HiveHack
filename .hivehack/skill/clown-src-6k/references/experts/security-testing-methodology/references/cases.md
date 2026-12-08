# 安全测试execution-framework — 实战案例库

> 正文按 A4.1 只保留案例指针；完整实战案例、日期化标注与实例化数据统一存放于此。

## SRC 实战审计案例

- **大型互联网公司 SRC 信息收集与攻击面测绘（通用方法论）**：见 `enterprise-src-recon.md`。按资产域梳理、SSO/OIDC 攻击面、网关行为测绘、内部服务暴露、技术栈指纹、攻击链优先级六步展开，可迁移到其他大型互联网公司 SRC 场景。
- **无认证数据采集端点分析**（API 对任意参数返回 Success 时的系统性判定）：见 `unauthenticated-endpoint-analysis.md`。通过 JSON 解析验证、Content-Type 过滤、app_key 差分、请求处理假设、持久化旁证确认数据是否被实际处理/持久化。

## 批量 POC 通杀案例

- **HTTP 代理格式（全 URL 请求行）CTF 利用**：见 `http-proxy-format-ctf.md`。

## 其他参考

- `cognitive-type-system.md`：认知类型系统展开。
- `experimental-validation-pipeline.md`：实验验证流水线展开。
- `research-os-execution-layer.md`：研究执行层展开。
- `ctf-skills-analysis.md` / `anthropic-cybersecurity-skills.md` / `penetration-skill-v10-audit-summary.md`：外部技能集审计参考。
