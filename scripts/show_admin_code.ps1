# Windows PowerShell 5.1에서 실행합니다. 콘솔이나 클립보드에 코드를 출력하지 않습니다.
param([switch]$TestLayout)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

function Read-LotteryAdminCode {
    $path = Join-Path $env:LOCALAPPDATA 'AiLotteryLab\admin-code.dat'
    $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path), $null, $scope)
    try {
        if ($bytes.Length -ne 48) { throw '등록 파일 형식 오류' }
        return [BitConverter]::ToString($bytes, 0, 16).Replace('-', '').ToLowerInvariant()
    } finally {
        [Array]::Clear($bytes, 0, $bytes.Length)
    }
}

function Show-LotteryAdminCode {
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = [Windows.Forms.Form]::new()
    $form.Text = 'AI 복권 연구소 · 관리자 전용'
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $form.MinimizeBox = $false
    $form.AutoScaleMode = 'Dpi'
    $form.AutoScaleDimensions = [Drawing.SizeF]::new(96, 96)
    $form.ClientSize = [Drawing.Size]::new(514, 212)
    $form.Font = [Drawing.Font]::new('Malgun Gothic', 10)
    $form.BackColor = [Drawing.Color]::White

    $label = [Windows.Forms.Label]::new()
    $label.SetBounds(22, 18, 478, 55)
    $label.Text = "https://lotto-3sch.onrender.com/admin 에서만 사용하세요.$([Environment]::NewLine)코드를 표시한 뒤 Ctrl+C로 복사하세요. 60초 뒤 창이 닫힙니다."

    $field = [Windows.Forms.TextBox]::new()
    $field.SetBounds(22, 82, 470, 34)
    $field.ReadOnly = $true
    $field.BackColor = [Drawing.Color]::WhiteSmoke
    $field.Font = [Drawing.Font]::new('Consolas', 15)
    $field.TextAlign = 'Center'
    $field.UseSystemPasswordChar = $true

    $reveal = [Windows.Forms.CheckBox]::new()
    $reveal.SetBounds(23, 143, 218, 42)
    $reveal.Text = '접속 코드 표시 및 선택'
    $reveal.Add_CheckedChanged({
        $field.UseSystemPasswordChar = -not $reveal.Checked
        if ($reveal.Checked) {
            $null = $field.Focus()
            $field.SelectAll()
        }
    })
    $form.Add_Deactivate({ $reveal.Checked = $false })

    $close = [Windows.Forms.Button]::new()
    $close.SetBounds(380, 143, 112, 42)
    $close.Text = '닫기'
    $close.DialogResult = 'Cancel'
    $form.CancelButton = $close
    $form.Controls.AddRange(@($label, $field, $reveal, $close))
    $form.ActiveControl = $reveal
    $timer = [Windows.Forms.Timer]::new()
    $timer.Interval = 60000
    $timer.Add_Tick({ $form.Close() })
    try {
        if ($TestLayout) {
            # 실제 파일이나 표시 창을 열지 않고 가상 문자로 가림과 선택을 검증합니다.
            $field.Text = 'x' * 32
            $reveal.Checked = $true
            if ($field.UseSystemPasswordChar -or $field.SelectionLength -ne 32) { throw '선택 오류' }
            $reveal.Checked = $false
            if (-not $field.UseSystemPasswordChar -or $form.Visible) { throw '가림 오류' }
            Write-Output 'Layout OK'
            return
        }
        $field.Text = Read-LotteryAdminCode
        $timer.Start()
        $null = $form.ShowDialog()
    } catch {
        if ($TestLayout) { throw }
        throw '이 PC에서 등록한 Windows 계정으로 접속 코드 파일을 열 수 있는지 확인해 주세요.'
    } finally {
        $timer.Dispose()
        $field.Clear()
        $form.Dispose()
    }
}

Show-LotteryAdminCode
