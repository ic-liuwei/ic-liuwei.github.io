---
title: 数字低功耗设计：时钟门控、电源域与UPF
date: 2026-10-30 19:05:00
categories:
  - 低功耗设计
tags:
  - 低功耗
  - UPF
  - 时钟门控
  - DVFS
description: 从动态功耗与漏电的公式出发，梳理时钟门控、电源门控、隔离、电平转换、状态保持，以及 UPF 在流程中的位置。
---

功耗不是一个“后端优化项”，而是从架构阶段就必须分配的资源。芯片烫不烫、电池撑多久、封装要不要加散热，往往在 RTL 写完之前就决定了。

这篇笔记从功耗构成讲起，覆盖数字设计中最常用的低功耗手段，并给出 UPF 的基本写法和检查清单。

<!--more-->

## 功耗从哪里来

CMOS 电路的总功耗可以粗略分成两部分：

```text
P_total = P_dynamic + P_static
P_dynamic = α · C · V² · f + P_short
P_static  ≈ I_leak · V
```

- **动态功耗**：翻转活动率 α、负载电容 C、电压 V、频率 f。注意电压是平方项，因此**降压比降频更有效**
- **短路功耗**：输入翻转时 PMOS/NMOS 同时导通的瞬间电流
- **静态功耗（漏电）**：亚阈值漏电、栅氧漏电、结漏电，随工艺先进而占比上升，且对温度极其敏感

由此得到四条基本策略：

1. 减少不必要的翻转（时钟门控、数据门控）
2. 降低翻转的电容（布局优化、减少长线）
3. 降低电压（DVFS、电源门控）
4. 减少漏电（多阈值单元、电源门控、体偏置）

## 时钟门控：性价比最高的动态功耗优化

时钟树通常占总动态功耗的 20%~40%。如果一个寄存器在某个周期不需要更新，就没必要给它送时钟。

综合工具可以自动插入**集成时钟门控单元（ICG, Integrated Clock Gating）**：

```systemverilog
// 综合器通常能识别这种写法并插入 ICG
always_ff @(posedge clk or negedge rst_n) begin
  if (!rst_n)      data_q <= '0;
  else if (enable) data_q <= data_d;
end
```

对应的门控单元：

```text
clk ──────►┌─────────┐
           │   ICG   │──► gclk ──► 寄存器时钟
enable ───►│ E       │
scan_en ──►│ SE      │
           └─────────┘
```

要点：

- 使用库里的 ICG，不要自己用 `and` 门搭，否则会有毛刺和时钟树问题
- 门控使能要满足时序要求（通常需要在时钟低电平期间稳定）
- 门控粒度越细，节省越多，但 ICG 面积、时钟树复杂度和 CTS 难度也越高
- 别忘了测试模式：scan enable 要能强制打开时钟

### 数据门控与操作数隔离

当整个数据通路在某模式下不工作时，除了关时钟，还可以阻止数据翻转：

```systemverilog
// 操作数隔离：不使能时把输入钳位，避免组合逻辑无意义翻转
assign mult_a = en ? a : '0;
assign mult_b = en ? b : '0;
```

综合工具也能自动做操作数隔离，但手动写出来意图更明确，也更容易被约束和验证。

## 电源门控：用开关切断漏电

时钟门控省的是动态功耗；要省漏电，必须**断电**。电源门控通过电源开关（power switch）把某个电源域从常开电源上断开。

这会带来一系列必须配套的电路：

| 结构 | 作用 | 不加会怎样 |
| --- | --- | --- |
| Isolation cell | 断电域输出钳位到已知电平 | 悬空信号传播到常开域，引发短路/功能错误 |
| Level shifter | 不同电压域之间转换电平 | 低电压驱动高电压域，噪声容限不足 |
| Retention register | 断电前保存关键状态 | 唤醒后状态丢失，需要重新初始化 |
| Power switch | 控制域电源通断 | 无法真正省漏电 |
| Always-on buffer | 为常开控制信号提供缓冲 | 控制信号随域断电而失效 |

### 隔离策略

```systemverilog
// 概念示意：断电时输出被隔离为 0
// 实际由 UPF 插入 isolation cell，RTL 不需要手写
```

隔离钳位值要与下游逻辑匹配：如果下游是低有效使能，钳位到 1 可能更安全。这个选择必须在规格里写清楚，不能交给工具默认值。

### 状态保持

Retention register 在主电源断开时由备用电源维持状态。使用时要注意：

- 哪些寄存器需要保持（通常只保留控制状态，不保留大数据）
- 保存/恢复时序（save/restore 信号）
- retention 寄存器的面积和漏电开销
- 复位后第一次唤醒的初始化流程

## DVFS：按需供给

动态电压频率调节（DVFS）根据负载切换电压/频率档位：

- 高性能模式：高电压、高频率
- 均衡模式：中等电压/频率
- 低功耗模式：低电压、低频率
- 休眠模式：关时钟、关电源

实现上需要：

- 多个时钟源与无毛刺切换（glitch-free clock mux）
- 电压调节器与电源管理单元（PMU）配合
- 跨电压域的电平转换
- 切换过程中的时序安全（先降频再降压，先升压再升频）

## UPF：把功耗意图写进流程

UPF（Unified Power Format）用 Tcl 描述电源域、电源开关、隔离和保持策略，供综合、PnR、STA、形式验证和仿真共同使用。

一个最小示例：

```tcl
# 定义电源域
create_power_domain PD_TOP
create_power_domain PD_GPU -elements {u_gpu}

# 定义电源
create_supply_port VDD
create_supply_port VDD_GPU
create_supply_net  VDD
create_supply_net  VDD_GPU
connect_supply_net VDD     -ports {VDD}
connect_supply_net VDD_GPU -ports {VDD_GPU}

# GPU 域可断电
set_domain_supply_net PD_GPU \
  -primary_power_net VDD_GPU \
  -primary_ground_net VSS

create_power_switch sw_gpu \
  -domain PD_GPU \
  -input_supply_port  {vin  VDD} \
  -output_supply_port {vout VDD_GPU} \
  -control_port       {sleep pwr_en} \
  -on_state          {on vout {vin && !sleep}} \
  -off_state         {off {sleep}}

# 隔离：GPU 输出在断电时钳位为 0
set_isolation iso_gpu \
  -domain PD_GPU \
  -isolation_power_net VDD \
  -clamp_value 0 \
  -applies_to outputs

# 保持：关键控制寄存器
set_retention ret_gpu \
  -domain PD_GPU \
  -retention_power_net VDD \
  -elements {u_gpu/u_ctrl/*_reg*}
```

UPF 的常见坑：

- 电源域边界与 RTL 层次不一致，后期改动代价大
- 隔离单元的方向/位置错误，导致断电域仍有信号驱动常开域
- 电平转换遗漏，仿真通过但硅片上噪声容限不足
- 电源开关的控制信号本身在断电域里，形成“自己关自己”的死锁
- UPF 与 SDC 的时钟/电源模式没有对齐，签核覆盖不全

## 功耗分析与验证

| 阶段 | 方法 | 输出 |
| --- | --- | --- |
| RTL | 活动率仿真 + 功耗估算 | 模块级功耗预算 |
| 综合 | 门级功耗报告 | 动态/漏电分解 |
| PnR | 带寄生参数的功耗分析 | IR-drop、EM、热点 |
| 签核 | 多模式、多 corner 分析 | 峰值电流、平均功耗、热图 |

关键点：

- **活动率（switching activity）** 必须来自真实场景的仿真向量，拍脑袋的默认值没有意义
- 要区分典型、峰值和低功耗模式
- 峰值电流决定电源网络和封装，平均值决定散热
- 低功耗模式的进出流程也要验证，不能只测稳态

## 低功耗检查清单

- [ ] 每个模块都有功耗预算，且分解到时钟、组合逻辑、存储
- [ ] 时钟门控覆盖率高，ICG 使能时序正确
- [ ] 不使用组合逻辑自建时钟门控
- [ ] 电源域划分与 RTL 层次一致，边界有文档
- [ ] 每个断电域的输出都有隔离，钳位值经过确认
- [ ] 跨电压域的信号都有电平转换
- [ ] 需要保持的状态已列出，retention 控制时序正确
- [ ] 电源开关控制信号来自常开域
- [ ] DVFS 切换顺序和时钟切换无毛刺
- [ ] 功耗验证覆盖典型/峰值/低功耗/唤醒场景
- [ ] UPF 与 SDC 的模式、corner 对齐

低功耗设计的核心不是“多加几个门控”，而是**把功耗当成功能来设计、验证和签核**。一个没有验证过的低功耗模式，和不存在没有区别——甚至更危险，因为你会以为它省了电。
