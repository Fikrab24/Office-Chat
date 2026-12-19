# Creates an internal LAN certificate authority and a server TLS certificate.
# Run once in elevated PowerShell on the Office Chat Windows server.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$CertDir = Join-Path $Root 'certs'
New-Item -ItemType Directory -Path $CertDir -Force | Out-Null
if ((Test-Path (Join-Path $CertDir 'server.pfx')) -and (Test-Path (Join-Path $CertDir 'rootCA.crt'))) {
  $answer = Read-Host 'Existing TLS files found. Replace them? Type YES to replace'
  if ($answer -cne 'YES') { Write-Host 'No changes made.'; exit 0 }
}
$computer = $env:COMPUTERNAME
$dnsNames = @($computer, "$computer.$env:USERDNSDOMAIN", 'localhost') | Where-Object { $_ -and $_.Trim() } | Select-Object -Unique
$ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -ExpandProperty IPAddress -Unique)
$sanParts = @($dnsNames | ForEach-Object { 'DNS=' + $_ }) + @($ips | ForEach-Object { 'IPAddress=' + $_ }) + @('DNS=localhost','IPAddress=127.0.0.1')
$san = '2.5.29.17={text}' + ($sanParts -join '&')
$rootCert = New-SelfSignedCertificate -Subject "CN=Office Chat LAN Root CA - $computer" -CertStoreLocation 'Cert:\LocalMachine\My' -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256 -KeyUsage CertSign,CRLSign,DigitalSignature -NotAfter (Get-Date).AddYears(10) -TextExtension @('2.5.29.19={critical}{text}ca=TRUE')
$serverCert = New-SelfSignedCertificate -Subject "CN=$computer" -CertStoreLocation 'Cert:\LocalMachine\My' -Signer $rootCert -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyUsage DigitalSignature,KeyEncipherment -NotAfter (Get-Date).AddYears(2) -TextExtension @($san,'2.5.29.37={text}1.3.6.1.5.5.7.3.1')
$rootPath = Join-Path $CertDir 'rootCA.crt'
[System.IO.File]::WriteAllBytes($rootPath, $rootCert.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Cert))
$secure = Read-Host 'Create a PFX export password' -AsSecureString
if ($secure.Length -lt 12) { throw 'Use a PFX password of at least 12 characters.' }
$pfxPath = Join-Path $CertDir 'server.pfx'
Export-PfxCertificate -Cert $serverCert -FilePath $pfxPath -Password $secure -CryptoAlgorithmOption AES256_SHA256 | Out-Null
$plain = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { [IO.File]::WriteAllText((Join-Path $CertDir 'server.pfx.pass'), [Runtime.InteropServices.Marshal]::PtrToStringBSTR($plain), (New-Object System.Text.UTF8Encoding($false))) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($plain) }
# Trust the local root CA on the server itself.
$rootPublic = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($rootPath)
Import-Certificate -Cert $rootPublic -CertStoreLocation 'Cert:\LocalMachine\Root' | Out-Null
Write-Host ''
Write-Host 'Office Chat HTTPS certificate created.' -ForegroundColor Green
Write-Host "Certificate files: $CertDir"
Write-Host 'Restart Office Chat. On each employee device, visit http://SERVER-IP:3080 and follow the certificate installation steps.'
Write-Host 'Use a listed DNS name or LAN IP that is included in the certificate SAN.'
