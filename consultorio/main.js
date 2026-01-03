const { app, BrowserWindow } = require('electron');
const path = require('path');
const { spawn, fork } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');

// Obtener la ruta correcta según si estamos en desarrollo o producción
function getAppPath() {
  // En desarrollo: __dirname es la carpeta del proyecto
  // En producción: app.getAppPath() devuelve la ruta de la aplicación empaquetada
  return app.isPackaged ? app.getAppPath() : __dirname;
}

// Variable para almacenar el proceso del backend
let backendProcess = null;
let backendPort = 3000;
let isBackendRunning = false;
let instanceId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
let lockFilePath = path.join(os.tmpdir(), 'consultorio-backend.lock');

// Función para verificar si el backend ya está corriendo
function checkBackendRunning(port, callback) {
  const req = http.get(`http://localhost:${port}/api/health`, (res) => {
    callback(true); // Backend está corriendo
  });
  
  req.on('error', () => {
    callback(false); // Backend no está corriendo
  });
  
  req.setTimeout(1000, () => {
    req.destroy();
    callback(false);
  });
}

// Función para iniciar el backend
function startBackend(callback) {
  // Verificar si el backend ya está corriendo
  checkBackendRunning(backendPort, (isRunning) => {
    if (isRunning) {
      console.log('[Backend] El servidor backend ya está corriendo en el puerto', backendPort);
      isBackendRunning = true;
      if (callback) callback(true);
      return;
    }

    const appPath = getAppPath();
    const backendPath = path.join(appPath, 'backendConsul');
    const backendIndex = path.join(backendPath, 'src', 'index.js');
    
    // Verificar que existe el archivo del backend
    if (!fs.existsSync(backendIndex)) {
      console.error('Error: No se encontró el archivo del backend en:', backendIndex);
      console.error('App path:', appPath);
      console.error('Backend path:', backendPath);
      if (callback) callback(false);
      return;
    }

    // Configurar variables de entorno para el backend
    const env = {
      ...process.env,
      NODE_ENV: 'production',
      PORT: backendPort.toString(),
      // Asegurar que las rutas sean correctas
      APP_PATH: appPath
    };

    console.log('[Backend] Iniciando desde:', backendPath);
    console.log('[Backend] Archivo:', backendIndex);
    console.log('[Backend] Archivo existe:', fs.existsSync(backendIndex));

    // Usar fork() con ruta absoluta para mejor compatibilidad con Electron
    // fork() está diseñado para ejecutar módulos Node.js
    const absoluteBackendIndex = path.resolve(backendIndex);
    
    try {
      console.log('[Backend] Usando fork() con ruta absoluta:', absoluteBackendIndex);
      backendProcess = fork(absoluteBackendIndex, [], {
        cwd: backendPath,
        env: env,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        silent: false,
        execPath: process.execPath // Usar el mismo ejecutable de Electron
      });
    } catch (error) {
      console.error('[Backend] Error al hacer fork:', error);
      console.error('[Backend] Intentando con spawn...');
      
      // Si fork falla, intentar con spawn y node
      // En desarrollo, usar 'node' directamente
      // En producción, necesitamos encontrar node.exe
      const nodeCommand = app.isPackaged ? 'node' : 'node';
      
      backendProcess = spawn(nodeCommand, [absoluteBackendIndex], {
        cwd: backendPath,
        env: env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: true // Usar shell para encontrar node en PATH
      });
    }

    // Capturar salida del backend
    backendProcess.stdout.on('data', (data) => {
      const output = data.toString();
      console.log(`[Backend] ${output}`);
      
      // Detectar cuando el servidor está listo
      if (output.includes('Servidor corriendo en el puerto')) {
        isBackendRunning = true;
        if (callback) callback(true);
      }
    });

    backendProcess.stderr.on('data', (data) => {
      const error = data.toString();
      console.error(`[Backend Error] ${error}`);
      // Si hay un error crítico, intentar mostrar una ventana de error
      if (error.includes('Error') || error.includes('Cannot find')) {
        // Guardar el error para mostrarlo si es necesario
        console.error('[Backend] Error crítico detectado:', error);
      }
    });

    backendProcess.on('close', (code) => {
      console.log(`[Backend] Proceso cerrado con código ${code}`);
      backendProcess = null;
      isBackendRunning = false;
    });

    backendProcess.on('error', (error) => {
      console.error('[Backend] Error al iniciar:', error);
      console.error('[Backend] Detalles del error:', error.message, error.stack);
      backendProcess = null;
      isBackendRunning = false;
      if (callback) callback(false);
    });

    // Escuchar mensajes del proceso hijo (si usa fork)
    if (backendProcess.send) {
      backendProcess.on('message', (msg) => {
        console.log('[Backend] Mensaje del proceso:', msg);
      });
    }

    console.log('[Backend] Iniciando servidor backend...');
    
    // Timeout de seguridad: si después de 10 segundos no responde, considerar que falló
    setTimeout(() => {
      if (!isBackendRunning && backendProcess) {
        console.warn('[Backend] El backend no respondió en el tiempo esperado, pero continuando...');
        if (callback) callback(true); // Continuar de todas formas
      }
    }, 10000);
  });
}

// Función para registrar/desregistrar esta instancia
function registerInstance() {
  try {
    let instances = [];
    if (fs.existsSync(lockFilePath)) {
      const data = fs.readFileSync(lockFilePath, 'utf8');
      instances = JSON.parse(data);
    }
    instances.push(instanceId);
    fs.writeFileSync(lockFilePath, JSON.stringify(instances));
    console.log('[App] Instancia registrada:', instanceId);
  } catch (error) {
    console.error('[App] Error al registrar instancia:', error);
  }
}

function unregisterInstance() {
  try {
    if (fs.existsSync(lockFilePath)) {
      const data = fs.readFileSync(lockFilePath, 'utf8');
      let instances = JSON.parse(data);
      instances = instances.filter(id => id !== instanceId);
      
      if (instances.length === 0) {
        // Somos la última instancia, eliminar el archivo de lock
        fs.unlinkSync(lockFilePath);
        console.log('[App] Última instancia, cerrando backend...');
        return true; // Debe cerrar el backend
      } else {
        // Hay otras instancias, actualizar el archivo
        fs.writeFileSync(lockFilePath, JSON.stringify(instances));
        console.log('[App] Instancia desregistrada. Otras instancias activas:', instances.length);
        return false; // No cerrar el backend
      }
    }
    return true; // Si no hay archivo de lock, cerrar el backend
  } catch (error) {
    console.error('[App] Error al desregistrar instancia:', error);
    return true; // En caso de error, cerrar el backend por seguridad
  }
}

// Función para detener el backend
function stopBackend() {
  // Verificar si debemos cerrar el backend (solo si somos la última instancia)
  const shouldClose = unregisterInstance();
  
  if (shouldClose && backendProcess) {
    console.log('[Backend] Cerrando servidor backend...');
    backendProcess.kill('SIGTERM');
    backendProcess = null;
    isBackendRunning = false;
  } else if (!shouldClose) {
    console.log('[Backend] Otras instancias activas, manteniendo el backend corriendo');
  }
}

// Función para crear una ventana con sesión aislada
const createWindow = (sessionId = null) => {
  // Generar un ID de sesión único si no se proporciona
  const partitionId = sessionId || `session-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  
  const appPath = getAppPath();
  const iconPath = path.join(appPath, 'public', 'favicon.png');
  
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Configurar sesión aislada (como modo incógnito)
      partition: `persist:${partitionId}`, // Cada ventana tiene su propia sesión persistente
    },
  });

  const indexPath = path.join(appPath, 'dist', 'consultorio', 'browser', 'index.html');
  
  // Verificar que el archivo existe
  if (!fs.existsSync(indexPath)) {
    console.error('Error: No se encontró index.html en:', indexPath);
    console.error('App path:', appPath);
  }
  
  win.loadFile(indexPath);

  // Abrir DevTools para debug (TEMPORAL - comentar en producción final)
  // Descomentar la siguiente línea para ver errores en el ejecutable
  win.webContents.openDevTools();
  
  // Mostrar errores en la consola
  win.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error('[Window] Error al cargar:', errorCode, errorDescription, validatedURL);
  });

  return win;
};

// Permitir múltiples instancias de la aplicación
// Cada instancia tendrá su propio backend y sesiones aisladas
app.commandLine.appendSwitch('disable-features', 'OutOfBlinkCors');

// Cuando la aplicación está lista
app.whenReady().then(() => {
  // Registrar esta instancia
  registerInstance();
  
  // Iniciar el backend y esperar a que esté listo
  startBackend((success) => {
    if (success) {
      // Crear la primera ventana después de que el backend esté listo
      setTimeout(() => {
        createWindow();
      }, 1000);
    } else {
      console.error('[App] Error al iniciar el backend. La aplicación puede no funcionar correctamente.');
      // Crear ventana de todas formas para mostrar el error
      createWindow();
    }
  });

  // En macOS, recrear ventana cuando se hace clic en el dock
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Cerrar el backend cuando todas las ventanas se cierran
// Solo cerramos el backend si somos la última instancia (usando archivo de lock)
app.on('window-all-closed', () => {
  // Verificar si debemos cerrar el backend
  stopBackend();
  
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

// Cerrar el backend cuando la aplicación se cierra
app.on('before-quit', () => {
  stopBackend();
});

// Manejar el cierre de la aplicación
app.on('will-quit', () => {
  stopBackend();
});
