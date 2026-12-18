# 配置 Python 开发环境

> 从打开终端到导出依赖清单的 8 步演示：含 AI 初稿、人工修改与确认、批注、马赛克打码和手动补录。

## 1. 打开 Windows PowerShell

![第 1 步 · 图 1](<配置 Python 开发环境-20261218-2318-2.assets/step-01-01.png>)

![第 1 步 · 图 2](<配置 Python 开发环境-20261218-2318-2.assets/step-01-02.png>)

点击任务栏上的 **Windows 终端**，选择 Windows PowerShell。

## 2. 创建虚拟环境

![第 2 步截图](<配置 Python 开发环境-20261218-2318-2.assets/step-02-01.png>)

进入项目目录后，输入 python -m venv .venv，创建名为 **.venv** 的隔离环境。

## 3. 激活虚拟环境

![第 3 步截图](<配置 Python 开发环境-20261218-2318-2.assets/step-03-01.png>)

输入 .venv\\Scripts\\Activate.ps1 激活虚拟环境；命令提示符前出现 **(.venv)** 表示已生效。

## 4. 安装依赖 requests

![第 4 步截图](<配置 Python 开发环境-20261218-2318-2.assets/step-04-01.png>)

在虚拟环境中输入 **pip install requests**，等待安装完成。

> **批注 [1]**：生产项目建议固定版本号，例如 requests==2.32.3。

## 5. 验证安装

![第 5 步截图](<配置 Python 开发环境-20261218-2318-2.assets/step-05-01.png>)

运行 python -c "import requests; print(requests.\_\_version\_\_)"，终端输出 **2.32.3** 即说明安装成功。

## 6. 导出依赖清单

![第 6 步截图](<配置 Python 开发环境-20261218-2318-2.assets/step-06-01.png>)

输入 pip freeze &gt; requirements.txt，把当前环境的依赖版本写入文件。

## 7. 打码终端中的个人信息

![第 7 步截图](<配置 Python 开发环境-20261218-2318-2.assets/step-07-01.png>)

示例会隐藏终端路径中的 **用户名**。发布教程前请检查截图是否包含账号、路径或其他个人信息。

## 8. 退出虚拟环境

![第 8 步截图](<配置 Python 开发环境-20261218-2318-2.assets/step-08-01.png>)

确认版本号无误后输入 **exit** 并回车，退出虚拟环境。
