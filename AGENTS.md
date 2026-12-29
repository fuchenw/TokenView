# TokenView 协作规范

## Git 提交署名

本仓库中由编码 Agent 参与的每次提交都要注明实际使用的模型和推理档位。保留原 Git 作者，Agent 使用共同作者署名。

提交说明正文后空一行，按以下顺序写入末尾两行。两行之间不留空行，`Co-authored-by` 放在最后。

```text
Model: <实际模型 ID>
Co-authored-by: <模型显示名> <推理档位> <codex@openai.com>
```

以下仅为 Codex 示例，不是固定值。

```text
Model: gpt-6.3-astra
Co-authored-by: GPT-6.3 Astra Medium <codex@openai.com>
```

- 提交前核对实际参与本次改动的会话记录。Codex 优先查看对应轮次的 `turn_context.payload.model` 和 `effort` 或 `reasoning_effort`。不要用其他会话、默认配置、上一条提交或示例猜测。
- `Model` 原样保留模型 ID。共同作者使用正确的模型显示名和完整档位名，例如 `astra` 写作 `Astra`，`medium` 写作 `Medium`。不要写成 `Astro` 或 `Mid`。检查拼写，邮箱前留一个空格。
- Codex 使用本项目约定的 `<codex@openai.com>`。其他 Agent 使用其对应的共同作者邮箱。保留已有的人类共同作者，避免自动署名产生重复条目。
- 如果无法核实型号或档位，明确说明缺失项并向用户确认，不要编造。提交后用 `git log -1 --format=%B` 检查最终署名。
