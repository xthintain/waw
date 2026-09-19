# 生成本机域名 TLS 证书（优先 mkcert，浏览器可信任；否则 openssl 自签）
# 用法：pwsh -File scripts/win/ensure-local-tls.ps1
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Domain = if ($env:WAW_DOMAIN) { $env:WAW_DOMAIN } else { 'web-agent.x.nova.com' }
$TlsDir = Join-Path $Root ".waw\tls\$Domain"
$Cert = Join-Path $TlsDir 'fullchain.pem'
$Key = Join-Path $TlsDir 'privkey.pem'
$OpenSsl = 'C:\Program Files\Git\usr\bin\openssl.exe'

New-Item -ItemType Directory -Force -Path $TlsDir | Out-Null

function Test-ExistingCert {
  if (-not ((Test-Path $Cert) -and (Test-Path $Key))) { return $false }
  if (-not (Test-Path $OpenSsl)) { return $true }
  $text = & $OpenSsl x509 -in $Cert -noout -text 2>$null | Out-String
  if ($text -notmatch [regex]::Escape($Domain)) { return $false }
  & $OpenSsl x509 -in $Cert -noout -checkend 86400 2>$null | Out-Null
  return ($LASTEXITCODE -eq 0)
}

if (Test-ExistingCert) {
  Write-Host "[tls] reuse $TlsDir"
  return
}

$mkcert = Get-Command mkcert -ErrorAction SilentlyContinue
if ($mkcert) {
  Write-Host "[tls] mkcert for $Domain"
  & mkcert -cert-file $Cert -key-file $Key $Domain
  $caPem = Join-Path (& mkcert -CAROOT) 'rootCA.pem'
  if (Test-Path $caPem) {
    # mkcert -install 在无交互会话会卡住；用 certutil 写入本机受信任根
    certutil -addstore -f Root $caPem | Out-Null
  }
  Write-Host "[tls] mkcert done (local CA in Trusted Root)"
  return
}

if (-not (Test-Path $OpenSsl)) {
  throw 'mkcert 和 openssl 都不可用。请先: choco install mkcert -y'
}

Write-Host "[tls] openssl self-signed for $Domain"
$cnf = Join-Path $TlsDir 'openssl.cnf'
@"
[req]
distinguished_name = req_distinguished_name
x509_extensions = v3_req
prompt = no
[req_distinguished_name]
CN = $Domain
[v3_req]
subjectAltName = DNS:$Domain
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
"@ | Set-Content -Path $cnf -Encoding ascii
& $OpenSsl req -x509 -nodes -days 825 -newkey rsa:2048 -keyout $Key -out $Cert -config $cnf
Remove-Item $cnf -ErrorAction SilentlyContinue
Write-Host "[tls] self-signed done → $TlsDir"
