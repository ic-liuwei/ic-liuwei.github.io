---
title: 数字IC设计全流程：从RTL到GDSII
date: 2026-12-01 09:20:00
categories:
  - 数字IC设计
tags:
  - RTL
  - 综合
  - PnR
  - 签核
description: 把数字芯片从一行 RTL 变成可流片的 GDSII，中间到底发生了什么？一份工程视角的流程地图、阶段交付物与常见返工点。
---

一行 `assign y = a & b;` 到最终送去 foundry 的 GDSII，中间隔着一整条工具链和几十份报告。刚入行时最容易犯的错，是把流程当成“按顺序点工具”；真正决定项目成败的，是每个阶段**输入是否干净、输出是否可验证**。

这篇笔记把数字 IC 的主干流程串成一张地图，重点说明每个阶段在做什么、交付什么、以及哪些问题会拖到后面才爆炸。

<!--more-->

## 一张流程图

```text
Spec / 架构
   │  ├── 微架构、时钟方案、复位方案、功耗目标
   ▼
RTL 设计 ──► Lint / CDC / 形式检查
   │
   ▼
功能验证（UVM / 仿真 / 覆盖率）
   │
   ▼
逻辑综合（RTL → 门级网表 + SDC）
   │
   ├──► DFT 插入（scan / MBIST / boundary scan）
   ▼
布局布线（PnR：floorplan → placement → CTS → routing）
   │
   ▼
签核（STA / 功耗 / IR-drop / DRC / LVS / ERC）
   │
   ▼
GDSII → Tapeout
```

流程看起来是线性的，实际是**带反馈的迭代**：后端发现时序收敛不了，可能要回到 RTL 改流水线；功耗超标，可能要回到架构改时钟域；CDC 报出问题，可能要重画握手。

## 一、前端：把“想法”变成可综合的 RTL

### 1. 规格与微架构

这一阶段的产出不是代码，而是几份决定后面所有工作的文档：

- **功能规格**：模块边界、寄存器映射、协议行为、异常处理
- **微架构**：流水线级数、数据通路位宽、存储层次、仲裁策略
- **时钟与复位方案**：时钟源、分频/倍频、同步/异步复位、复位释放顺序
- **功耗目标**：典型/峰值功耗、低功耗模式、DVFS 档位
- **DFT 策略**：扫描链数量、测试时钟、MBIST 覆盖范围

> 经验：架构阶段省下的每一页文档，都会在后端以十次 ECO 的形式还回来。

### 2. RTL 编码

用 Verilog / SystemVerilog 描述寄存器传输级行为。这个阶段的关键不是“能仿真出正确结果”，而是**同时满足可综合、可测、可收敛**：

```systemverilog
// 一个带 valid/ready 背压的简单流水寄存器
module pipe_reg #(
  parameter int W = 32
) (
  input  logic         clk,
  input  logic         rst_n,
  input  logic         in_valid,
  output logic         in_ready,
  input  logic [W-1:0] in_data,
  output logic         out_valid,
  input  logic         out_ready,
  output logic [W-1:0] out_data
);

  logic [W-1:0] data_q;
  logic         valid_q;

  assign in_ready  = ~valid_q | out_ready;
  assign out_valid = valid_q;
  assign out_data  = data_q;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      data_q  <= '0;
      valid_q <= 1'b0;
    end else if (in_ready) begin
      data_q  <= in_data;
      valid_q <= in_valid;
    end
  end

endmodule
```

### 3. 静态检查

在跑长仿真之前，先把机器能查的问题查掉：

| 检查 | 关注点 | 典型问题 |
| --- | --- | --- |
| Lint | 编码规范、位宽、未驱动信号 | 隐式位宽截断、组合环、未初始化寄存器 |
| CDC | 跨时钟域路径 | 缺少同步器、多比特总线直接跨域 |
| RDC | 复位域交叉 | 异步复位释放不同步 |
| 形式验证 | 断言、等价性 | 状态机不可达、接口协议违例 |

### 4. 功能验证

用 UVM、定向测试、随机约束和覆盖率把设计逼到角落。验证不是“跑通就行”，而是回答三个问题：

1. 我测了什么？（功能覆盖率）
2. 我漏了什么？（代码覆盖率、断言覆盖）
3. 出错了能不能定位？（检查器、波形、日志）

## 二、综合：RTL 变成门

综合工具（Design Compiler、Genus、Yosys 等）做三件事：**翻译、优化、映射**。

- 读入 RTL、标准单元库、记忆体宏和时序约束
- 在满足时序/面积/功耗约束的前提下做逻辑优化
- 输出门级网表、SDC、面积与功耗报告

综合阶段最容易被忽略的是**约束质量**。约束写错，工具会“成功地”优化出一个错误的设计：

```tcl
create_clock -name clk_core -period 2.0 [get_ports clk]
set_clock_uncertainty 0.15 [get_clocks clk_core]
set_input_delay  -clock clk_core 0.8 [remove_from_collection [all_inputs] [get_ports clk]]
set_output_delay -clock clk_core 0.8 [all_outputs]
set_driving_cell -lib_cell BUFFD2BWP16P90 [remove_from_collection [all_inputs] [get_ports clk]]
set_load 0.05 [all_outputs]
```

综合后的第一份时序报告（通常看 WNS/TNS）就是架构决策的“体检单”。如果组合逻辑深度明显超标，继续往下推只会让后端更痛苦。

## 三、DFT：让芯片可被测试

流片回来发现芯片焊在板子上无法测试，是灾难性的。DFT 要在 PnR 之前把可测性结构插进去：

- **Scan chain**：把普通触发器串成移位寄存器，用 ATPG 生成测试向量
- **MBIST**：为 SRAM / ROM 内置自测试电路
- **Boundary scan (JTAG)**：板级互连测试
- **OCC**：片上时钟控制器，让 at-speed 测试成为可能

DFT 会带来面积、时序和布线的额外开销，因此**越早规划越好**。测试覆盖率、测试时间和测试功耗是三个需要同时权衡的指标。

## 四、后端：从门到版图

PnR 的主干步骤：

1. **Floorplan**：摆放宏单元、IO、电源网格，确定 die/core 尺寸
2. **Placement**：标准单元布局，同时做预 CTS 时序优化
3. **CTS**：构建时钟树，控制 skew、latency 和功耗
4. **Routing**：全局与详细布线，处理 DRC、串扰和天线效应
5. **Post-route 优化**：用真实寄生参数修时序、修 DRV

后端最怕的不是“有问题”，而是“问题发现得太晚”。一份干净的 SDC、合理的时钟结构和健康的 congestion，能让 PnR 从两周变成三天。

## 五、签核：用证据说话

签核阶段的每份报告都是一个“放行条件”：

| 签核项 | 检查内容 | 典型门槛 |
| --- | --- | --- |
| STA | setup / hold / 时钟 / IO 时序 | 全 corner 下 WNS ≥ 0，hold 无违例 |
| 功耗 | 动态、漏电、峰值电流 | 满足预算，无 EM/IR 热点 |
| IR-drop | 电源网络压降 | 静态/动态压降在阈值内 |
| DRC / LVS | 版图规则与网表一致性 | 零违例 |
| ERC | 电气规则（ESD、latch-up） | 零违例 |
| 形式等价 | RTL 与网表功能一致 | 等价通过 |

> 签核不是“工具说 OK”，而是“我知道每个 corner、每种模式都被覆盖了”。模式漏一个，硅片上就可能多一个“仅在高低温下复现”的 bug。

## 常见返工点

- **时钟方案没定清楚**：后端才发现需要额外的时钟域或分频，CDC 全部重做
- **复位策略混乱**：异步复位同步释放没做好，出现复位恢复/移除违例
- **约束与设计不同步**：RTL 改了接口，SDC 没更新，综合结果不可信
- **DFT 太晚介入**：扫描链插入后时序崩了，只能临时降频
- **功耗预算没有分解到模块**：到最后只能靠降频救场

## 小结

数字 IC 流程的本质，是**用一系列可验证的中间产物，逐步降低不确定性**：

- RTL 阶段降低“功能不确定性”
- 综合阶段降低“可实现性不确定性”
- 后端阶段降低“物理与时序不确定性”
- 签核阶段降低“流片风险”

每个阶段都应该能回答：我的输入是什么？输出给谁？失败模式是什么？把这三个问题写进 checklist，比记住工具菜单更有用。
