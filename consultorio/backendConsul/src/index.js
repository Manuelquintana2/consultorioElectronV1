const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

// Determinar archivo .env según NODE_ENV
let envFile;
if (process.env.NODE_ENV === 'production') {
    envFile = path.resolve(__dirname, '..', '.env.production');
    const envFileFallback = path.resolve(__dirname, '..', '.env');
    
    if (fs.existsSync(envFile)) {
        require('dotenv').config({ path: envFile });
        console.log('Variables de entorno cargadas desde .env.production');
    } else if (fs.existsSync(envFileFallback)) {
        // Si no existe .env.production, usar .env como fallback
        require('dotenv').config({ path: envFileFallback });
        console.log('Variables de entorno cargadas desde .env (fallback)');
    } else {
        console.warn('.env.production y .env no encontrados, usando variables del sistema');
        // Intentar cargar .env desde el directorio actual como último recurso
        require('dotenv').config();
    }
} else {
    // Desarrollo local usa simplemente .env
    require('dotenv').config();
    console.log('Variables de entorno cargadas desde .env');
}

const database = require('./database/postgres');

// Importar rutas
const authRoutes = require('./routes/auth');
const pacientesRoutes = require('./routes/pacientes');
const turnosRoutes = require('./routes/turnos');
const horariosRoutes = require('./routes/horarios');
const fichasKinesicasRoutes = require('./routes/fichas-kinesicas');
const odontogramasRoutes = require('./routes/odontogramas');
const reportesRoutes = require('./routes/reportes');
const pdfPacientesRoutes = require('./routes/pdf-pacientes');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware de seguridad
app.use(helmet());

// Middleware de logging
app.use(morgan('combined'));

// Middleware de CORS
app.use(cors({
    origin: process.env.FRONTEND_URL || ['http://localhost:3000', 'http://localhost:8080'],
    credentials: true
}));

// Middleware para parsear JSON (aumentar límite para archivos grandes)
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Servir archivos estáticos de uploads
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Middleware para manejar errores de parsing JSON
app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({
            success: false,
            message: 'JSON inválido'
        });
    }
    next();
});

// Rutas de API (deben ir antes del frontend)
app.use('/api/auth', authRoutes);
app.use('/api/pacientes', pacientesRoutes);
app.use('/api/turnos', turnosRoutes);
app.use('/api/horarios', horariosRoutes);
app.use('/api/fichas-kinesicas', fichasKinesicasRoutes);
app.use('/api/odontogramas', odontogramasRoutes);
app.use('/api/reportes', reportesRoutes);
app.use('/api/pdf-pacientes', pdfPacientesRoutes);

// Ruta de salud
app.get('/api/health', (req, res) => {
    res.json({
        success: true,
        message: 'Servidor funcionando correctamente',
        timestamp: new Date().toISOString()
    });
});

// Servir archivos estáticos del frontend (para Electron)
// Esto debe ir DESPUÉS de las rutas de API
const frontendPath = path.join(__dirname, '..', '..', 'dist', 'consultorio', 'browser');
if (fs.existsSync(frontendPath)) {
    // Servir archivos estáticos (JS, CSS, imágenes, etc.)
    app.use(express.static(frontendPath));
    
    // Para cualquier ruta que no sea API, servir index.html (SPA routing)
    app.get('*', (req, res) => {
        // Si es una ruta de API, ya fue manejada arriba, así que esto no debería ejecutarse
        // Pero por seguridad, verificamos
        if (req.path.startsWith('/api')) {
            return res.status(404).json({
                success: false,
                message: 'Ruta no encontrada'
            });
        }
        // Servir el index.html del frontend
        res.sendFile(path.join(frontendPath, 'index.html'));
    });
} else {
    // Si no existe el frontend compilado, mostrar mensaje
    app.get('/', (req, res) => {
        res.json({
            success: true,
            message: 'API del Consultorio Médico',
            version: '1.0.0',
            note: 'Frontend no encontrado. Ejecuta: npm run build en el directorio consultorio',
            endpoints: {
                auth: '/api/auth',
                pacientes: '/api/pacientes',
                turnos: '/api/turnos',
                horarios: '/api/horarios',
                fichasKinesicas: '/api/fichas-kinesicas',
                odontogramas: '/api/odontogramas',
                pdfPacientes: '/api/pdf-pacientes'
            }
        });
    });
}

// Middleware para manejar rutas de API no encontradas
app.use('/api/*', (req, res) => {
    res.status(404).json({
        success: false,
        message: 'Ruta no encontrada'
    });
});

// Middleware para manejar errores de multer (archivos muy grandes)
app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({
                success: false,
                message: 'El archivo es demasiado grande. Tamaño máximo: 50MB'
            });
        }
        return res.status(400).json({
            success: false,
            message: 'Error al subir el archivo: ' + err.message
        });
    }
    next(err);
});

// Middleware para manejar errores globales
app.use((err, req, res, next) => {
    console.error('Error no manejado:', err);
    res.status(500).json({
        success: false,
        message: 'Error interno del servidor'
    });
});

// Función para iniciar el servidor
async function startServer() {
    try {
        // Asegurar que el directorio de uploads existe
        const uploadsDir = path.join(__dirname, 'uploads');
        const uploadsPdfsDir = path.join(uploadsDir, 'pdfs');
        if (!fs.existsSync(uploadsPdfsDir)) {
            fs.mkdirSync(uploadsPdfsDir, { recursive: true });
            console.log('Directorio de uploads creado:', uploadsPdfsDir);
        }
        
        // Inicializar base de datos
        await database.init();
        console.log('Base de datos inicializada correctamente');

        // Iniciar servidor
        app.listen(PORT, () => {
            console.log(`Servidor corriendo en el puerto ${PORT}`);
            console.log(`API disponible en: http://localhost:${PORT}`);

        });
    } catch (error) {
        console.error('Error al iniciar el servidor:', error);
        process.exit(1);
    }
}

// Manejar señales de terminación
process.on('SIGINT', () => {
    console.log('\nCerrando servidor...');
    database.close();
    process.exit(0);
});

process.on('SIGTERM', () => {
    console.log('\nCerrando servidor...');
    database.close();
    process.exit(0);
});

// Iniciar servidor
startServer(); 