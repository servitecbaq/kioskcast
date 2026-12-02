; KioskCast Hub — instalador de Windows (Inno Setup 6).
;
;   ISCC.exe installer.iss
;
; Lo normal es lanzar build-installer.ps1, que monta el stage (dist-installer\app), baja el
; node.exe y el nssm.exe (dist-installer\bin) y llama a este archivo pasando /DMyAppVersion y
; /DStageDir.
;
; Lo que NO toca nunca, ni al instalar ni al desinstalar:
;   C:\KioskCast\hub\data\           (kioskcast.db con las cuentas, auth.json, hub-secret.json, capturas)
;   C:\KioskCast\hub\public\media\   (los vídeos e imágenes subidos desde el panel)
; Esos dos árboles no viajan dentro del instalador —el stage se monta sin ellos—, así que Inno no
; los escribe; y en [Dirs] llevan uninsneveruninstall para que tampoco se los lleve al desinstalar.
;
; Los /D por línea de comandos (AppId, MyAppName, ServiceName, HttpPort, UdpPort, DefaultRoot) los
; usa build-installer.ps1 para el build de pruebas: sin otro AppId, Inno reconocería la aplicación
; como ya instalada y escribiría encima de C:\KioskCast\hub.

#ifndef MyAppName
  #define MyAppName "KioskCast Hub"
#endif
#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif
#define MyAppPublisher "Servitecbaq"
#define MyAppURL "https://servitecbaq.com"
; El AppId es lo que Inno usa para saber «esta aplicación ya está instalada». Un build de pruebas con
; el mismo AppId se pondría a instalar ENCIMA del hub de verdad, así que se puede cambiar por /D.
#ifndef AppId
  #define AppId "{{C9AEC663-20A9-404D-9B25-AF89335400D8}"
#endif
; El stage se busca junto a este archivo; build-installer.ps1 lo pasa con /DStageDir cuando monta
; el stage en otra parte, así que el valor de aquí sólo importa lanzando ISCC a mano.
#ifndef StageDir
  #define StageDir "..\dist-installer"
#endif
#ifndef ServiceName
  #define ServiceName "KioskCastHub"
#endif
#ifndef HttpPort
  #define HttpPort 8421
#endif
#ifndef UdpPort
  #define UdpPort 8422
#endif
#ifndef DefaultRoot
  #define DefaultRoot "{sd}\KioskCast\hub"
#endif
#ifndef OutputBaseFilename
  #define OutputBaseFilename "KioskCast-Setup"
#endif
; Icono propio, generado desde hub\public\img\brand\favicon-180.png (ver LEEME, apartado del
; instalador). Sin él, Explorer y "Aplicaciones" usan el icono del archivo que se declare en
; UninstallDisplayIcon —antes era node.exe, así que el hub aparecía con el logo de Node.js.
#define KcIcon "kioskcast.ico"

[Setup]
AppId={#AppId}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
AppContact={#MyAppPublisher} — https://servitecbaq.com
AppComments=Señalización digital en red local: hub, panel web y agente para Android TV. Software libre bajo GPL-3.0.
DefaultDirName={#DefaultRoot}
DisableProgramGroupPage=yes
DisableWelcomePage=no
; La GPL-3.0 exige que quien reciba el programa reciba el texto de la licencia: esta página la
; muestra antes de instalar y sale del LICENSE que build-installer.ps1 mete en el stage.
LicenseFile={#StageDir}\app\LICENSE
PrivilegesRequired=admin
SetupIconFile={#KcIcon}
; Los datos que lee Explorer, "Aplicaciones" y el propio instalador. Inno rellena Empresa y
; Producto de AppPublisher y AppName, pero deja FileVersion y Copyright vacíos si no se los
; das: un .exe sin versión propia parece un artefacto a medio compilar.
VersionInfoVersion={#MyAppVersion}
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion={#MyAppVersion}
VersionInfoProductTextVersion={#MyAppVersion}
VersionInfoDescription={#MyAppName} Setup
VersionInfoCopyright=Copyright (C) 2026 {#MyAppPublisher}. Software libre bajo la GPL-3.0, sin garantía.
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=output
OutputBaseFilename={#OutputBaseFilename}
Compression=lzma2/max
SolidCompression=yes
; El icono del paso anterior, no node.exe: en "Aplicaciones y características" el hub se ve como
; KioskCast, no como un bulto de Node.js.
UninstallDisplayIcon={app}\KioskCast.ico
UninstallDisplayName={#MyAppName}
SetupLogging=yes

[Messages]
; Windows no deja tocar el texto de su propia ventana de UAC, así que lo que el instalador va a
; hacer en el equipo se dice aquí, en la primera página, antes de que nadie pulse nada: sin esto
; se le da a "Sí" a ciegas y después aparecen un servicio nuevo y dos reglas de cortafuegos que
; nadie explicó. Es el sitio donde más desconfianza se genera, así que va contado de entrada.
WelcomeLabel2=Esto instala el hub de KioskCast (Servitecbaq) en este equipo.%n%nQué hace exactamente, y para qué le sirve el mando de administrador:%n- Copia el hub en la carpeta que elija y registra un servicio de Windows llamado «{#ServiceName}», que es lo que levanta el panel y reparte el contenido a las pantallas al encender el equipo.%n- Abre el puerto TCP {#HttpPort} y el UDP {#UdpPort} en el cortafuegos, sólo en redes privadas o de dominio, para que las pantallas lo encuentren en la red local.%n%nNo toca nada más del sistema, no se conecta a internet y no envía datos fuera de la red. Es software libre bajo la GPL-3.0: sin garantía, y con derecho a ver y cambiar el código.

[Tasks]
; La casilla del final. Se atiende en [Run] con su bandera postinstall, no en ssPostInstall: ese
; paso corre ANTES de las entradas de [Run] y el navegador llegaría a un puerto vacío.
Name: launchpanel; Description: "Abrir el panel de KioskCast en el navegador (http://localhost:{#HttpPort})"

[Files]
; El hub con sus dependencias ya resueltas para el node.exe que se empaqueta. ignoreversion
; sustituye los archivos del programa en cada actualización; como data\ y public\media\ no están
; en el stage, no hay nada que las sobrescriba.
Source: {#StageDir}\app\*; DestDir: {app}; Flags: recursesubdirs createallsubdirs ignoreversion
Source: {#StageDir}\bin\node.exe; DestDir: {app}\runtime; Flags: ignoreversion
Source: {#StageDir}\bin\nssm.exe; DestDir: {app}\runtime; Flags: ignoreversion
; Junto al ejecutable, y no sólo dentro del .exe: es el icono que declara UninstallDisplayIcon,
; así que "Aplicaciones" lo lee de aquí.
Source: {#KcIcon}; DestDir: {app}; Flags: ignoreversion

[Dirs]
Name: {app}\data; Flags: uninsneveruninstall
Name: {app}\public\media; Flags: uninsneveruninstall

[Code]
var
  AccessPage: TInputQueryWizardPage;
  WriteAuth: Boolean;
  CredOk: Boolean;
  SinContrasena: Boolean;

function NL: String;
begin
  { Salto de línea para los mensajes. Es función y no #13#10 escrito en el texto porque ISPP toma
    toda línea que empiece por almohadilla como directiva de preprocesador: un #13#10 al principio
    de una línea continuada aborta la compilación con «Unknown preprocessor directive». }
  Result := #13#10;
end;

function CredFile: String;
begin
  Result := ExpandConstant('{tmp}\kc-cred.txt');
end;

function AuthFile: String;
begin
  Result := ExpandConstant('{app}\data\auth.json');
end;

function DbFile: String;
begin
  Result := ExpandConstant('{app}\data\kioskcast.db');
end;

function AbreNavegador: Boolean;
begin
  { La casilla de abrir el navegador sólo tiene sentido si hay alguien delante. En /VERYSILENT las
    tareas vienen marcadas por defecto y el instalador abriría una ventana en el servidor.
    Se declara sin argumentos: un Check de la seccion [Run] no los recibe, a diferencia de los
    callbacks code que sí llevan su Param. }
  Result := not WizardSilent;
end;

procedure InitializeWizard;
begin
  AccessPage := CreateInputQueryPage(wpSelectDir,
    'Configuración de Acceso al Portal KioskCast',
    'Usuario y contraseña con los que se abrirá el panel desde cualquier equipo de la red.',
    'Se guardan sólo en este PC, con hash scrypt, en data\kioskcast.db (auth.json queda de ' +
    'reserva). La contraseña: mínimo 6 caracteres, sin acentos ni eñes.');
  AccessPage.Add('Usuario administrador', False);
  AccessPage.Add('Contraseña del portal', True);
  AccessPage.Add('Repetir contraseña', True);
  AccessPage.Values[0] := 'servitecbaq';
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  { Actualización: si el hub ya tiene portal con contraseña, no se le pisa.
    Modo silencioso (/SILENT, /VERYSILENT): la página no se ve, pero Inno llama a NextButtonClick
    con los campos vacios, la validacion falla y el instalador se aborta solo (codigo 1). Se salta
    aqui y PrepareToInstall deja constancia de que el portal queda sin cuentas. }
  Result := (AccessPage <> nil) and (PageID = AccessPage.ID) and
    (FileExists(AuthFile) or WizardSilent);
end;

function NombreValido(S: String): Boolean;
var
  I: Integer;
  C: Char;
begin
  Result := (Length(S) >= 2) and (Length(S) <= 32);
  if not Result then Exit;
  for I := 1 to Length(S) do begin
    C := S[I];
    if not ((C >= 'a') and (C <= 'z')) and not ((C >= '0') and (C <= '9')) and
       not (C = '.') and not (C = '_') and not (C = '-') then begin
      Result := False;
      Exit;
    end;
  end;
  { El primer carácter no puede ser punto, guion bajo ni guion: lo mismo que exige el hub. }
  C := S[1];
  if (C = '.') or (C = '_') or (C = '-') then Result := False;
end;

function ContrasenaValida(S: String): Boolean;
var
  I: Integer;
  C: Char;
begin
  Result := Length(S) >= 6;
  if not Result then Exit;
  for I := 1 to Length(S) do begin
    C := S[I];
    if (C < ' ') or (C > '~') then begin
      Result := False;
      Exit;
    end;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Pass1, Pass2, User: String;
begin
  Result := True;
  if (AccessPage = nil) or (CurPageID <> AccessPage.ID) then Exit;
  User := Trim(AccessPage.Values[0]);
  Pass1 := AccessPage.Values[1];
  Pass2 := AccessPage.Values[2];
  if User = '' then begin
    MsgBox('Escribe un usuario para abrir el portal.', mbInformation, MB_OK);
    Result := False;
  end else if not NombreValido(User) then begin
    MsgBox('El usuario admite 2 a 32 caracteres: minúsculas, números, punto, guion bajo o medio, ' +
      'y tiene que empezar por letra o número.', mbInformation, MB_OK);
    Result := False;
  end else if not ContrasenaValida(Pass1) then begin
    if Length(Pass1) < 6 then
      MsgBox('La contraseña necesita al menos 6 caracteres.', mbInformation, MB_OK)
    else
      MsgBox('La contraseña admite sólo caracteres imprimibles sin acentos (letras, números y símbolos).',
        mbInformation, MB_OK);
    Result := False;
  end else if Pass1 <> Pass2 then begin
    MsgBox('Las dos contraseñas no coinciden.', mbInformation, MB_OK);
    Result := False;
  end;
  { Aviso honesto del caso raro: base de datos con cuentas y auth.json perdido. La cuenta nueva
    no será administradora porque el hub ya tiene dueños. }
  if Result and FileExists(DbFile) and (not FileExists(AuthFile)) then
    MsgBox('Este hub ya tiene una base de datos con cuentas, pero no quedó auth.json.' + NL + NL +
      'La cuenta que crees ahora entra como usuario normal, no como administrador: el ' +
      'primero que hubo en el hub ya está dentro. Si necesitas mando de verdad, usa el usuario ' +
      'que consta en el panel.', mbInformation, MB_OK);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  R: Integer;
begin
  Result := '';
  WriteAuth := not FileExists(AuthFile);
  { En /SILENT e /VERYSILENT Inno no muestra la página de acceso y sus campos llegan vacíos: no hay
    contraseña que escribir. Se deja constancia en el log y se avisa al terminar, en vez de lanzar un
    init-auth que fallaría por contraseña corta. }
  SinContrasena := WriteAuth and (AccessPage.Values[1] = '');
  if SinContrasena then begin
    Log('KioskCast: instalacion en modo silencioso sin contrasena: el portal queda sin cuentas.');
    WriteAuth := False;
  end else if WriteAuth then
    Log('KioskCast: sin auth.json, se escribiran las credenciales de la pantalla de acceso.')
  else
    Log('KioskCast: auth.json ya existe, se conservan usuario y contraseña.');
  { El servicio viejo tiene node.exe abierto y Windows no deja sustituir el archivo. Se para y se
    quita el registro; si no había ninguno, nada molesta. }
  Exec(ExpandConstant('{sys}\net.exe'), 'stop {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, R);
  Exec(ExpandConstant('{sys}\sc.exe'), 'delete {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, R);
  Sleep(1500);
end;

procedure EscribirCredenciales;
var
  R: Integer;
  App, Node, Args: String;
begin
  { La contraseña no va en la línea de comandos: ahí la leería cualquiera con un
    Get-CimInstance Win32_Process y quedaría escrita en el log de Inno (SetupLogging=yes).
    Se deja en un archivo de la carpeta temporal de Inno —la borra al terminar, y node borra el
    archivo antes— y entra con la forma @ruta de --init-auth.
    Se ejecuta con Exec directo, sin pasar por powershell.cmd: así R es el código de salida de
    node (0 = cuentas escritas) y no hay comillas que romper. Por eso esto va en ssPostInstall
    y no en [Run]: una entrada [Run] no puede consultar el resultado y el instalador cerraría
    conforme cuando el portal quedó sin dueño. }
  App := ExpandConstant('{app}');
  Node := ExpandConstant('{app}\runtime\node.exe');
  { El usuario viene de la pantalla de acceso y ya pasó NextButtonClick: sólo admite minúsculas,
    números, punto, guion bajo o medio, así que no hay comilla que escapar ni espacio que
    descolocar el argumento. La contraseña, en cambio, puede llevar cualquiera: por eso viaja en
    un archivo y no en la línea de comandos. }
  Args := 'server.js --init-auth ' + Trim(AccessPage.Values[0]) + ' "@' + CredFile + '"';
  if not SaveStringToFile(CredFile, AccessPage.Values[1], False) then begin
    CredOk := False;
    Log('KioskCast: no se pudo escribir el archivo temporal de la contraseña.');
    Exit;
  end;
  if Exec(Node, Args, App, SW_HIDE, ewWaitUntilTerminated, R) then
    CredOk := (R = 0)
  else
    CredOk := False;
  DeleteFile(CredFile);
  if CredOk then
    Log('KioskCast: credenciales escritas.')
  else
    Log('KioskCast: init-auth fallo (codigo ' + IntToStr(R) + ').');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  { ssPostInstall corre con los archivos ya copiados y antes de [Run]: el node.exe empaquetado
    existe y data\ está creado, así que las credenciales se escriben aquí. }
  if (CurStep = ssPostInstall) and WriteAuth then EscribirCredenciales;
  if CurStep <> ssDone then Exit;
  { Cada aviso va DOS veces: al log y al SuppressibleMsgBox. El log es lo único que sobrevive en una
    instalación desatendida; el Suppressible es el que ve el que está delante, y /SILENT o /VERYSILENT
    ya implican /SUPPRESSMSGBOXES, que sí silencia a SuppressibleMsgBox. Un MsgBox normal NO queda
    silenciado por esa bandera y paraba la instalación hasta que alguien daba a Aceptar. }
  if SinContrasena then begin
    Log('KioskCast: el portal quedo sin cuentas (instalacion silenciosa): ejecuta node server.js --set-password en la carpeta del hub.');
    SuppressibleMsgBox('La instalación se hizo en modo silencioso, así que nadie pudo escribir el ' +
      'usuario y la contraseña del portal.' + NL + NL +
      'Abre una consola en la carpeta del hub y escribe' + NL + NL +
      '    node server.js --set-password' + NL + NL +
      'o vuelve a lanzar el instalador sin /SILENT. Sin cuentas el portal no deja entrar a nadie: ' +
      'no es un fallo, es la puerta cerrada.', mbInformation, MB_OK, IDOK);
  end;
  if WriteAuth and not CredOk then begin
    Log('KioskCast: ATENCION, init-auth fallo: el portal quedo sin cuentas. Ejecuta node server.js --set-password en la carpeta del hub.');
    SuppressibleMsgBox('El portal quedó sin credenciales: no se pudo ejecutar node server.js --init-auth.' +
      NL + NL + 'Abre una consola en la carpeta del hub y escribe' + NL + NL +
      '    node server.js --set-password' + NL + NL +
      'y entra con ese usuario. El resto de la instalación —servicio y cortafuegos— sí quedó hecho.',
      mbCriticalError, MB_OK, IDOK);
  end;
end;

function InitializeUninstall(): Boolean;
var
  R: Integer;
begin
  { Antes de que Inno empiece a borrar: el servicio tiene node.exe cargado y Windows no deja
    quitarlo. Se para y se da de baja aquí; las entradas de [UninstallRun] repiten por si acaso. }
  Exec(ExpandConstant('{app}\runtime\nssm.exe'), 'stop {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, R);
  Exec(ExpandConstant('{app}\runtime\nssm.exe'), 'remove {#ServiceName} confirm', '', SW_HIDE, ewWaitUntilTerminated, R);
  Exec(ExpandConstant('{sys}\sc.exe'), 'delete {#ServiceName}', '', SW_HIDE, ewWaitUntilTerminated, R);
  Result := True;
end;

[Run]
; 1) dejar limpio el registro del servicio si algo lo dejó huérfano
Filename: {app}\runtime\nssm.exe; Parameters: "remove {#ServiceName} confirm"; WorkingDir: {app}; Flags: runhidden

; 2) cortafuegos. Antes esto pasaba por powershell.exe con -ExecutionPolicy Bypass, y un
;    instalador que suelta una consola con la política de ejecución apagada es exactamente el
;    patrón que vigilan los antivirus y el control de aplicaciones: daba igual que el resto
;    estuviera limpio. netsh.exe es binario de Microsoft, firmado, y hace lo mismo en dos líneas.
;    Se quita primero la regla del mismo nombre para no duplicarla en cada actualización. El
;    nombre lleva el del servicio, así que una instalación de pruebas (otro servicio, otros
;    puertos) no borra las reglas del hub de verdad. La regla «KioskCast TCP/UDP» que dejó en su
;    día el despliegue manual sigue ahí, intacta y sin duplicar.
;    profile=private,domain (y no "any"): el hub sólo se expone en redes de la casa o de dominio,
;    nunca en una red pública que alguien active en el portátil del hub.
Filename: {sys}\netsh.exe; Parameters: "advfirewall firewall delete rule name=""{#ServiceName} TCP"" dir=in"; Flags: runhidden
Filename: {sys}\netsh.exe; Parameters: "advfirewall firewall add rule name=""{#ServiceName} TCP"" dir=in action=allow protocol=tcp localport={#HttpPort} profile=private,domain description=""KioskCast: panel y reparto del hub"""; Flags: runhidden
Filename: {sys}\netsh.exe; Parameters: "advfirewall firewall delete rule name=""{#ServiceName} UDP"" dir=in"; Flags: runhidden
Filename: {sys}\netsh.exe; Parameters: "advfirewall firewall add rule name=""{#ServiceName} UDP"" dir=in action=allow protocol=udp localport={#UdpPort} profile=private,domain description=""KioskCast: descubrimiento del hub por UDP"""; Flags: runhidden

; 3) el servicio que levanta el hub con el Windows, con el node.exe empaquetado y sus puertos fijados
Filename: {app}\runtime\nssm.exe; Parameters: "install {#ServiceName} ""{app}\runtime\node.exe"""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppParameters ""server.js"""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppDirectory ""{app}"""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} DisplayName ""{#MyAppName}"""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} Description ""Panel y reparto de contenido de KioskCast (TCP {#HttpPort}, UDP {#UdpPort})."""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} Start SERVICE_AUTO_START"; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppExit Default Restart"; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppRestartDelay 5000"; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppEnvironmentExtra ""KIOSKCAST_PORT={#HttpPort}"" ""KIOSKCAST_UDP_PORT={#UdpPort}"""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppStdout ""{app}\data\hub-servicio.log"""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppStderr ""{app}\data\hub-servicio.log"""; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppRotateFiles 1"; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "set {#ServiceName} AppRotateBytes 2097152"; WorkingDir: {app}; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "start {#ServiceName}"; WorkingDir: {app}; Flags: runhidden

; 4) la casilla del final: [Run] se procesa en orden, así que esto va después de arrancar el servicio
Filename: "http://localhost:{#HttpPort}"; Flags: postinstall nowait shellexec; Tasks: launchpanel; Check: AbreNavegador

[UninstallRun]
Filename: {app}\runtime\nssm.exe; Parameters: "stop {#ServiceName}"; RunOnceId: kcStop; Flags: runhidden
Filename: {app}\runtime\nssm.exe; Parameters: "remove {#ServiceName} confirm"; RunOnceId: kcRemove; Flags: runhidden
; por si nssm.exe ya no estuviera en la carpeta: sc se ocupa de un servicio huérfano
Filename: {sys}\sc.exe; Parameters: "delete {#ServiceName}"; RunOnceId: kcScDelete; Flags: runhidden
Filename: {sys}\netsh.exe; Parameters: "advfirewall firewall delete rule name=""{#ServiceName} TCP"" dir=in"; RunOnceId: kcFwTcp; Flags: runhidden
Filename: {sys}\netsh.exe; Parameters: "advfirewall firewall delete rule name=""{#ServiceName} UDP"" dir=in"; RunOnceId: kcFwUdp; Flags: runhidden
