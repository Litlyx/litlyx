## Regression Tests - Round 1 & Round 2

本测试套件为前两轮功能改动提供回归保障：
- **Round 1**: 事件去重逻辑 (Event Deduplication)
- **Round 2**: Dashboard 时区统一 (Dashboard Timezone Unification)

---

### 测试目录结构

```
litlyx-main/
├── shared_global/
│   └── tests/
│       └── unit/
│           └── redis-stream-service.dedup.test.ts  # Round 1: 去重逻辑单元测试
│
├── dashboard/
│   └── server/
│       └── tests/
│           └── unit/
│               └── timeline-service.timezone.test.ts  # Round 2: 时区聚合单元测试
│
├── tests/
│   └── integration/
│       └── round-1-round-2.integration.test.ts  # 集成测试（覆盖三类关键场景）
│
├── vitest.config.ts   # Vitest 配置文件
└── TESTS.md           # 本文档
```

---

### 测试框架

- **测试框架**: [Vitest](https://vitest.dev/)
- **类型支持**: TypeScript

---

### 测试覆盖范围

#### Round 1: 事件去重逻辑 (Event Deduplication)

**单元测试** (`shared_global/tests/unit/redis-stream-service.dedup.test.ts`):

| 测试用例 | 描述 |
|---------|------|
| 指纹生成一致性 | 相同事件数据应生成相同指纹 |
| 指纹生成差异性 | 不同事件应生成不同指纹 |
| 事件类型支持 | 支持 event/visit/keep_alive/unknown 类型 |
| 可选字段处理 | 缺失可选字段时应优雅处理 |
| 首次事件检测 | 首次出现的事件应返回 false (非重复) |
| 重复事件检测 | 已处理的事件应返回 true (重复) |
| 事件区分 | 不同事件应能正确区分 |
| 自定义前缀支持 | 支持自定义 Redis key 前缀 |

**集成测试** (`tests/integration/round-1-round-2.integration.test.ts`):

| 测试场景 | 描述 |
|---------|------|
| 并发重试 | 10 个并发相同事件，应只处理一次，其余视为重复 |
| 顺序重试 | 同一事件连续调用，首次非重复，后续均为重复 |
| 不同事件 | 不同事件不应被视为重复 |
| TTL 窗口 | 去重记录应在 TTL 过期后失效 |

#### Round 2: 时区聚合逻辑 (TimelineService Timezone)

**单元测试** (`dashboard/server/tests/unit/timeline-service.timezone.test.ts`):

| 测试用例 | 描述 |
|---------|------|
| 默认时区 | 未指定时区时应使用 UTC |
| 指定时区 | 应正确使用指定的时区参数 |
| 时区差异 | UTC 与 UTC+8 的日期边界应不同 |
| 月份边界 | 月份聚合应考虑时区 |
| 切片验证 | 应支持时区感知的切片有效性检查 |
| 聚合管道时区 | `$dateTrunc` 聚合应包含正确的 timezone 参数 |
| 粒度映射 | 不同 slice 应映射到正确的 MongoDB 聚合单位 |
| 跨天分桶 | 跨天时间点在不同时区应分属不同桶 |
| 域名筛选 | 应支持按 domain 筛选 |
| 自定义筛选 | 应支持自定义 $match 条件 |
| 组合筛选 | 时区、域名、自定义筛选应可组合使用 |

**集成测试** (`tests/integration/round-1-round-2.integration.test.ts`):

| 测试场景 | 描述 |
|---------|------|
| UTC 分桶 | UTC 时区下的日期分桶应正确 |
| UTC+8 分桶 | Asia/Shanghai 时区下的日期分桶应与 UTC 不同 |
| UTC-5 分桶 | America/New_York 时区的跨天边界处理 |
| 小时粒度 | 小时级别的分桶应正确 |
| 时区影响边界 | 相同 UTC 时间在不同时区应分属不同日期桶 |

#### 筛选组合场景 (Filter Combination)

| 测试场景 | 描述 |
|---------|------|
| 域名+时区 | 域名筛选与时区聚合可组合使用 |
| 多条件组合 | page + browser + country 多条件组合筛选 |
| 空结果处理 | 无匹配结果时应正确处理 |
| 时间范围 | 时间范围筛选应正确工作 |

---

### 如何执行测试

#### 1. 安装依赖

```bash
# 在项目根目录
pnpm install -D vitest
```

#### 2. 运行所有测试

```bash
# 运行所有测试
pnpm test

# 或使用 vitest 直接运行
npx vitest run
```

#### 3. 运行特定测试

```bash
# 运行单元测试
npx vitest run shared_global/tests/unit/redis-stream-service.dedup.test.ts
npx vitest run dashboard/server/tests/unit/timeline-service.timezone.test.ts

# 运行集成测试
npx vitest run tests/integration/round-1-round-2.integration.test.ts

# 以监控模式运行（开发时使用）
npx vitest
```

#### 4. 生成覆盖率报告

```bash
npx vitest run --coverage
```

---

### 已知限制

#### 1. 单元测试

- **模拟 Redis**: 单元测试使用内存模拟的 Redis 客户端，不依赖真实 Redis 实例。这适用于逻辑验证，但不适合测试 Redis 特定的并发行为。
- **无真实 MongoDB**: 时区聚合测试不依赖真实 MongoDB，仅验证聚合管道的生成逻辑。
- **dayjs 时区插件**: 测试使用 dayjs 的时区模拟，与真实 MongoDB `$dateTrunc` 的时区行为可能存在细微差异。

#### 2. 集成测试

- **简化模型**: 集成测试使用简化的数据模型，不测试完整的服务链路。
- **无真实服务**: 不启动真实的 consumer/dashboard 服务进行端到端测试。
- **网络延迟**: 并发测试不模拟真实的网络延迟和 Redis 原子操作场景。

#### 3. 依赖要求

- 需要 Node.js 18+
- 测试文件使用 ESM 模块语法 (`import/export`)

---

### 关键场景详细说明

#### 场景 1: 并发重试 (Concurrent Retry)

**问题背景**:
- 前端可能因网络问题重试发送同一事件
- 同一事件可能被多个 consumer 实例并发处理

**测试验证**:
- 10 个并发请求处理同一事件
- 至少 1 个请求成功处理 (返回 false)
- 其余请求应识别为重复 (返回 true)

**实际实现**:
- 使用 Redis `SETNX` 模式 (通过 `exists + setEx`)
- 指纹基于事件关键属性生成

#### 场景 2: 跨天分桶 (Cross-Day Bucket)

**问题背景**:
- 用户在 UTC+8 时区选择 "1月1日"
- 后端使用 UTC 聚合，实际统计的是 UTC 12月31日的数据
- 导致展示时间与统计分桶不一致

**测试验证**:
- 同一 UTC 时间在不同时区应分属不同日期
- `2026-01-01T16:00:00Z` (UTC) 在 UTC+8 是 `2026-01-02 00:00:00`
- 聚合管道中的 `$dateTrunc.timezone` 应正确设置

**实际实现**:
- MongoDB `$dateTrunc` 的 `timezone` 参数
- 前端 `x-timezone` 请求头 → 后端 `getRequestContext` → `TimelineService`
- 缓存 key 包含时区避免数据混淆

#### 场景 3: 筛选组合 (Filter Combination)

**问题背景**:
- 用户可能同时应用多个筛选条件
- 时区聚合应与其他筛选条件正确组合

**测试验证**:
- 域名筛选 + 时区聚合
- 多条件组合 (page + browser + country)
- 空结果场景正确处理

**实际实现**:
- `$match` 阶段组合所有筛选条件
- 时区参数贯穿整个聚合管道

---

### 维护建议

1. **添加新功能时**: 同步编写对应的单元测试
2. **修复 bug 时**: 添加回归测试确保 bug 不再重现
3. **定期运行**: 在 CI/CD 流程中自动运行测试
4. **真实环境测试**: 建议在 staging 环境进行端到端测试

---

### 参考

- [Vitest 文档](https://vitest.dev/)
- [MongoDB $dateTrunc](https://www.mongodb.com/docs/manual/reference/operator/aggregation/dateTrunc/)
- [dayjs timezone 插件](https://day.js.org/docs/en/plugin/timezone)
