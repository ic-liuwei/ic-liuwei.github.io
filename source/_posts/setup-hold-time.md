---
title: 建立时间与保持时间：把时序路径算明白
date: 2026-11-24 21:10:00
categories:
  - 时序分析
tags:
  - STA
  - 时序约束
  - 触发器
description: 用一条寄存器到寄存器的路径，把 setup/hold 的不等式、skew、uncertainty 和常见修复手段一次讲清楚。
---

面试里问“什么是建立时间和保持时间”，大部分人能背出定义；但给一条真实路径，问“这里的 hold 为什么会在先进工艺下变难”，能答清楚的人就少了很多。

这篇笔记从触发器的采样窗口出发，把 setup/hold 的检查写成不等式，再用一组具体数字走一遍计算，最后整理修复手段。

<!--more-->

## 触发器到底在什么时候采样

D 触发器在时钟有效沿附近对 D 端采样。数据不是“沿到了才需要稳定”，而是必须在窗口内保持稳定：

- **建立时间（setup time, T_su）**：数据必须在时钟沿**之前**稳定的最短时间
- **保持时间（hold time, T_h）**：数据必须在时钟沿**之后**继续保持的最短时间

可以把触发器想成一扇门：时钟沿是门开合的瞬间，数据必须在门开之前到位，并在门关之后再多待一会儿。违例分别叫 **setup violation** 和 **hold violation**。

```text
             ┌── T_su ──┐
     D  ─────┘          └──────────
                    │
     CLK ───────────┴──────────────
                    ▲
                 采样沿
                    └── T_h ──┐
```

## 一条 reg-to-reg 路径

考虑最典型的路径：启动触发器 FF1 → 组合逻辑 → 捕获触发器 FF2，两者由同一个时钟驱动（先不考虑分频）。

定义：

- `T_clk`：时钟周期
- `T_cq`：触发器时钟沿到 Q 输出的延迟
- `T_logic`：组合逻辑延迟
- `T_skew`：捕获时钟相对启动时钟的偏斜，`T_skew = T_capture - T_launch`
- `T_unc`：时钟不确定性（jitter、OCV 等）
- `T_su / T_h`：触发器的建立/保持时间

### Setup 检查

数据必须在**下一个**采样沿之前到达并稳定：

```text
T_clk + T_skew ≥ T_cq + T_logic,max + T_su + T_unc
```

等价于 setup slack：

```text
slack_setup = (T_clk + T_skew) - (T_cq + T_logic,max + T_su + T_unc)
```

要点：

- 看**最大**组合延迟（慢 corner、高温低压、worst-case RC）
- 时钟周期越小，setup 越难
- `T_skew` 为正（捕获时钟更晚）对 setup 有利

### Hold 检查

同一个时钟沿，新数据不能来得太快，把本该被捕获的旧数据冲掉：

```text
T_cq + T_logic,min ≥ T_h + T_skew + T_unc
```

等价于 hold slack：

```text
slack_hold = (T_cq + T_logic,min) - (T_h + T_skew + T_unc)
```

要点：

- 看**最小**组合延迟（快 corner、低温高压、best-case RC）
- 与时钟周期无关，**降频救不了 hold**
- `T_skew` 为正（捕获时钟更晚）对 hold 不利

> 这就是为什么先进工艺里 hold 越来越难：线延迟占比上升、OCV 变大、时钟树 skew 更难压，而 hold 的裕量本来就只有几十皮秒。

## 一组具体数字

假设 `T_clk = 2.0 ns`（500 MHz），某条路径：

| 参数 | 值 |
| --- | --- |
| T_cq | 0.12 ns |
| T_logic,max | 1.35 ns |
| T_logic,min | 0.10 ns |
| T_su | 0.08 ns |
| T_h | 0.05 ns |
| T_skew | +0.05 ns |
| T_unc | 0.15 ns |

Setup：

```text
slack = (2.00 + 0.05) - (0.12 + 1.35 + 0.08 + 0.15)
      = 2.05 - 1.70
      = +0.35 ns   ✅
```

Hold：

```text
slack = (0.12 + 0.10) - (0.05 + 0.05 + 0.15)
      = 0.22 - 0.25
      = -0.03 ns   ❌
```

这条路径 setup 有 350 ps 裕量，hold 却差了 30 ps。注意：**hold 违例不能靠降低时钟频率解决**，因为不等式里根本没有 `T_clk`。

## 时钟不确定性从哪来

`T_unc` 不是一个随手填的魔法数，它通常包含：

- **PLL jitter**：周期抖动与长期抖动
- **OCV / AOCV / POCV**：片上工艺偏差导致的延迟差异
- **Clock skew**：时钟树不同分支的到达时间差（有时单独建模）
- **CRPR**：共同路径悲观度移除，避免重复计算

约束里常见写法：

```tcl
create_clock -name clk -period 2.0 [get_ports clk]
set_clock_uncertainty -setup 0.12 [get_clocks clk]
set_clock_uncertainty -hold  0.06 [get_clocks clk]
set_clock_transition 0.08 [get_clocks clk]
```

setup 和 hold 的 uncertainty 通常分开给，hold 一般更小。

## 修复手段

### Setup 违例

| 手段 | 原理 | 代价 |
| --- | --- | --- |
| 插入流水线寄存器 | 把长组合路径切成两段 | 增加 latency，需要改协议 |
| 逻辑重构 / 重定时 | 减少关键路径级数 | 改动 RTL，验证成本 |
| 门级优化（sizing、buffering） | 降低单元与线延迟 | 面积、功耗上升 |
| 有用偏斜（useful skew） | 让捕获时钟晚到 | 可能恶化其他路径的 hold |
| 降频 | 增大 T_clk | 性能损失，最后手段 |

### Hold 违例

| 手段 | 原理 | 代价 |
| --- | --- | --- |
| 插入延迟单元 | 增加数据路径 min delay | 面积、功耗，可能影响 setup |
| 调整时钟树 skew | 让捕获时钟更早到 | 影响全局平衡 |
| 缩短数据路径 | 减少 min delay | 通常很难，方向反了 |
| 在 RTL 加寄存器 | 改变路径结构 | 功能与 latency 变化 |

> 工程上，hold 通常在 PnR 后集中修，因为此时 RC 才准确；但如果在综合阶段就看到大量 hold 违例，往往说明时钟方案或约束本身有问题。

## 多周期与 false path

不是所有路径都需要按单周期检查：

```tcl
# 乘法器允许两个周期完成
set_multicycle_path 2 -setup -from [get_cells mult_reg*] -to [get_cells out_reg*]
set_multicycle_path 1 -hold  -from [get_cells mult_reg*] -to [get_cells out_reg*]

# 静态配置寄存器，功能上不需要时序检查
set_false_path -from [get_cells cfg_reg*]
```

两个原则：

1. **先证明功能上确实允许**，再写例外约束。例外约束是“免死金牌”，也是最容易掩盖真 bug 的地方。
2. setup 的 multicycle 要配套写 hold，否则 hold 检查点会跑到错误的位置。

## 检查清单

- [ ] 所有时钟都有 `create_clock`，频率与架构一致
- [ ] 生成时钟（分频、门控、PLL 输出）都有 `create_generated_clock`
- [ ] 输入/输出延迟按板级实际时序设置，而不是拍脑袋
- [ ] setup/hold uncertainty 区分设置，来源可解释
- [ ] 跨时钟域路径有同步器，并配合 `set_max_delay -datapath_only` 或 `set_false_path`
- [ ] 每条 false path / multicycle 都有文档说明原因
- [ ] 所有 corner（SS/TT/FF、温度、电压）都跑过 STA
- [ ] hold 在 FF corner 下零违例

把这条路径的不等式真正理解之后，时序报告里那些 `arrival`、`required`、`slack` 就不再是抽象数字，而是“数据在路上花了多久、时钟给了多少时间”的直白账本。
