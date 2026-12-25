# Once, by the owner of the project: makes the key that signs the app's updates. Nothing secret is shown or goes through a chat.
#   private key: %USERPROFILE%\void-chave\void.key, and the GitHub secret VOID_UPDATE_KEY
#   public key:  src-tauri\tauri.conf.json, to be committed
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:USERPROFILE 'void-chave'
$key = Join-Path $folder 'void.key'
$conf = Join-Path $PSScriptRoot 'src-tauri\tauri.conf.json'
if (Test-Path $key) { throw "Já existe uma chave em $key. Trocar a chave deixa os apps instalados sem atualização." }
$text = [IO.File]::ReadAllText($conf)
if (-not $text.Contains('"pubkey": ""')) { throw 'O projeto já tem uma chave pública.' }
gh auth status | Out-Null
if ($LASTEXITCODE) { throw 'Entre no GitHub antes: gh auth login' }
New-Item -ItemType Directory -Force $folder | Out-Null
Push-Location $PSScriptRoot
try { npx tauri signer generate --ci -w $key | Out-Null } finally { Pop-Location }
if ($LASTEXITCODE -or -not (Test-Path "$key.pub")) { throw 'A chave não foi criada.' }
[IO.File]::ReadAllText($key).Trim() | gh secret set VOID_UPDATE_KEY --repo joelsondeveloper/void-ai
if ($LASTEXITCODE) { Remove-Item $key, "$key.pub"; throw 'O GitHub não guardou a chave. Nada mudou: rode de novo.' }
$public = [IO.File]::ReadAllText("$key.pub").Trim()
[IO.File]::WriteAllText($conf, $text.Replace('"pubkey": ""', '"pubkey": "' + $public + '"'))
Write-Host ''
Write-Host 'Pronto. A chave está nos Secrets do GitHub, e a parte pública entrou no projeto.'
Write-Host "Falta uma coisa: copie o arquivo $key para um lugar seu fora deste PC (gerenciador de senhas ou pendrive) e nunca o envie a ninguém."
