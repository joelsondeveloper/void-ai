# A window over the whole screen, as a video or a game, for a few seconds.
param([int]$seconds = 5)
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object Windows.Forms.Form -Property @{ FormBorderStyle = 'None'; WindowState = 'Maximized'; BackColor = 'Black'; TopMost = $true; Text = 'video' }
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = $seconds * 1000 }
$timer.Add_Tick({ $form.Close() })
$form.Add_Shown({ $form.Activate(); $timer.Start() })
[void]$form.ShowDialog()
