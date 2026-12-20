# 显式选择 Fake-IP HTTP fetch

`@dsmm/dsmm/web-fetch-fakeip` 是独立 Cordis 插件，向原生 `ctx.web` 注册 fetch provider `dsmm-http-fakeip`。插件只做入口 URL、字面量地址和代理路由校验，HTTP 传输、DNS、重定向、响应限制和取消均交给当前 DSH `HttpFetchProvider`。它不替换 WebRuntime，不注册 `http`，不改变 Search、工具审批、凭据或系统网络。只有用户主动挂载并选择该 provider 时才应启用。

## 集成与选择

宿主提供 `@deepseek-ai/dsh-web-fetch-http`、`@deepseek-ai/dsh-web`、`@deepseek-ai/dsh-http-proxy` 和 Cordis；`ipaddr.js` 是 DSMM 的地址处理依赖。包 export `./web-fetch-fakeip`，types 指向 `./lib/web-fetch-fakeip.d.ts`。

在用户所选 profile 中显式挂载入口并选择 provider：

```yaml
- id: web
  config:
    fetchProvider: dsmm-http-fakeip
- insert:
    - id: dsmm-http-fakeip
      name: '@dsmm/dsmm/web-fetch-fakeip'
      config: {}
```

配置项为 `maxResponseBytes`（默认 5,000,000）、`maxBodyChars`（100,000）、`timeoutMs`（30,000）、`maxRedirects`（5）、`userAgent`（原生默认值）和 `denyCidrs`（空数组）。

## 地址与代理边界

- 字面量必须是公网 unicast，或精确的 Fake-IP `198.18.0.0/16`；显式 `denyCidrs` 优先。
- loopback、私网、链路本地、`198.19.*` 等地址在入口拒绝。mapped IPv6 按其 IPv4 地址判断。
- 通过公开 `proxyRouteFor()` 读取原生路由，不解释环境变量，也不安装或修改代理。
- 应走代理的 Fake-IP literal、Fake-IP mapped literal、代理 IPv6 literal，以及配置本地 deny 时无法由入口确认的域名请求，会在调用原生 provider 前返回 `WEB_FAKEIP_PROXY_UNSUPPORTED`。
- 未命中入口拒绝条件的请求直接交给原生 provider；本插件不承诺 DNS pinning、NAT64 检查或代理远端 DNS 的本地策略。

## 验证

```powershell
node --test --experimental-strip-types --import ./test/prompt-source-loader.mjs --test-concurrency=1 test/web-fetch-address-policy.test.ts test/web-fetch-fakeip.test.ts
```

测试覆盖地址分类、CIDR deny、代理入口拒绝、provider 注册与原生委托。测试替换 native `fetch` 时只证明调用边界，不证明网络连通性。

## 来源与许可

地址分类逻辑改编自 DeepSeek 官方 tag `dsh-v0.2.1-rc.2` 的 `packages/web/web-fetch-http/src/network.ts`，通过公开 `ipaddr.js` 使用，不导入 SDK 私有路径。

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
