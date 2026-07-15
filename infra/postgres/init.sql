-- Auth service
CREATE USER auth_user WITH PASSWORD 'auth_pass';
CREATE DATABASE auth_db OWNER auth_user;

-- Restaurant service
CREATE USER restaurant_user WITH PASSWORD 'restaurant_pass';
CREATE DATABASE restaurant_db OWNER restaurant_user;

-- Order service
CREATE USER order_user WITH PASSWORD 'order_pass';
CREATE DATABASE order_db OWNER order_user;

-- Driver-matching service
CREATE USER driver_user WITH PASSWORD 'driver_pass';
CREATE DATABASE driver_db OWNER driver_user;

-- Payment service
CREATE USER payment_user WITH PASSWORD 'payment_pass';
CREATE DATABASE payment_db OWNER payment_user;